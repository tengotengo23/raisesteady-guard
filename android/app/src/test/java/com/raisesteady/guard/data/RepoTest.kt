package com.raisesteady.guard.data

import com.raisesteady.guard.guard.ForegroundTimeline
import com.raisesteady.guard.pin.Pin
import com.raisesteady.guard.rules.UsageMath
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The files Guard keeps survive the process: a new Repo on the same folder reads them back (D3). */
class RepoTest {
    @get:Rule val dir = TemporaryFolder()
    private val min = 60_000L

    @Test fun theForegroundRecordIsReadBackByANewProcess() = runBlocking {
        val t = ForegroundTimeline()
        t.moved("game", 0)
        t.moved("notes", 6 * min)
        val firstJob = SupervisorJob()
        Repo(dir.root, CoroutineScope(firstJob + Dispatchers.IO)).saveTimeline(t.record(0, 8 * min))
        firstJob.cancelAndJoin() // the process dies

        val secondJob = SupervisorJob()
        val rec = Repo(dir.root, CoroutineScope(secondJob + Dispatchers.IO)).readTimeline()
        secondJob.cancelAndJoin()
        val restarted = ForegroundTimeline().apply { restore(rec, 0) }
        val per = UsageMath.intervals(restarted.since(0), 30 * min).groupBy { it.pkg }.mapValues { e -> e.value.sumOf { it.lengthMs } }
        assertEquals(6 * min, per["game"])
        assertEquals(2 * min, per["notes"])
    }

    private val family = Settings(
        setupDone = true, bandId = "9-12", gameMinutes = 45, block = listOf("games.example"),
        pin = PinRecord(rounds = 1, salt = "c2FsdA==", hash = "aGFzaA=="),
    )

    /** One run of the app: a new process on the same files. */
    private fun <T> run(body: suspend (Repo) -> T): T = runBlocking {
        val job = SupervisorJob()
        try {
            body(Repo(dir.root, CoroutineScope(job + Dispatchers.IO)))
        } finally {
            job.cancelAndJoin()
        }
    }

    private fun file(name: String) = File(dir.root, name)

    /**
     * A settings file that cannot be read any more (a full or failing storage, a power cut) must not
     * start Guard as if it had never been set up: no filter, no limits, and a setup anyone can do.
     */
    @Test fun damagedSettingsDoNotEndTheProtection() {
        run { it.updateSettings { family } }
        val whole = file("settings.json").readText()
        for ((what, damaged) in listOf("nothing" to "", "blanks" to "   \n", "half" to whole.take(whole.length / 2), "other bytes" to "\u0000".repeat(400))) {
            file("settings.json").writeText(damaged)
            assertEquals(what, family, run { it.readSettings() })
            assertEquals("$what, one start later", family, run { it.readSettings() })
        }
    }

    @Test fun theCopyFollowsEveryChange() {
        run { it.updateSettings { family } }
        run { it.updateSettings { s -> s.copy(gameMinutes = 90) } }
        file("settings.json").writeText("{")
        assertEquals(90, run { it.readSettings() }.gameMinutes)
        run { it.updateSettings { Settings() } } // "Turn protection off"
        file("settings.json").writeText("{")
        assertEquals(Settings(), run { it.readSettings() })
    }

    @Test fun settingsFromAnEarlierVersionGetTheirCopyAtTheNextStart() {
        file("settings.json").writeText(JsonSerializer.json.encodeToString(Settings.serializer(), family))
        run { withTimeout(5_000) { while (!file("settings.json.copy").exists()) delay(20) } }
        file("settings.json").writeText("")
        assertEquals(family, run { it.readSettings() })
    }

    @Test fun aDamagedCopyIsMadeAnew() {
        run { it.updateSettings { family } }
        file("settings.json.copy").writeText("{")
        run { assertEquals(family, it.readSettings()); withTimeout(5_000) { while (file("settings.json.copy").readText() == "{") delay(20) } }
        file("settings.json").writeText("{")
        assertEquals(family, run { it.readSettings() })
    }

    /** Without a readable copy there is nothing to go by: setup starts again, as on a new device. */
    @Test fun bothFilesDamaged() {
        run { it.updateSettings { family } }
        file("settings.json").writeText("{")
        file("settings.json.copy").writeText("{")
        assertFalse(run { it.readSettings() }.setupDone)
    }

    @Test fun theParentPinStillOpensAfterTheRepair() {
        run { it.updateSettings { s -> s.copy(setupDone = true, pin = Pin.hash("4862")) } }
        file("settings.json").writeText("")
        val pin = run { it.readSettings() }.pin
        assertTrue(Pin.check("4862", pin, State().pinLock, 0).first.ok)
        assertFalse(Pin.check("4863", pin, State().pinLock, 0).first.ok)
    }
}
