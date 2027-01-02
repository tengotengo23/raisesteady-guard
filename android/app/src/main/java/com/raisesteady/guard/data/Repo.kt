package com.raisesteady.guard.data

import android.content.Context
import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.raisesteady.guard.guard.TimelineRecord
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/** JSON files for DataStore (kotlinx.serialization). Unknown keys are ignored, so older files still load. */
class JsonSerializer<T>(private val serializer: KSerializer<T>, override val defaultValue: T) : Serializer<T> {
    override suspend fun readFrom(input: InputStream): T {
        val text = input.readBytes().decodeToString() // an empty file is a damaged one
        return try {
            json.decodeFromString(serializer, text)
        } catch (e: SerializationException) {
            throw CorruptionException("unreadable ${serializer.descriptor.serialName}", e)
        } catch (e: IllegalArgumentException) {
            throw CorruptionException("unreadable ${serializer.descriptor.serialName}", e)
        }
    }

    override suspend fun writeTo(t: T, output: OutputStream) {
        output.write(json.encodeToString(serializer, t).encodeToByteArray())
    }

    companion object {
        val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    }
}

/**
 * The files Guard keeps, all on this device (no backup, allowBackup=false): settings.json (what
 * the parent set, the PIN hash) with its copy, state.json (pause, more time, PIN lock, settings unlock),
 * usage.json (30 days of minutes; no site names), timeline.json (today's foreground record, kept
 * for counting without usage access). One process.
 */
class Repo(private val dir: File, private val scope: CoroutineScope) {
    constructor(context: Context, scope: CoroutineScope) : this(File(context.filesDir, "datastore"), scope)

    private fun <T> store(name: String, ser: KSerializer<T>, default: T, kept: () -> T? = { null }): DataStore<T> = DataStoreFactory.create(
        serializer = JsonSerializer(ser, default),
        corruptionHandler = ReplaceFileCorruptionHandler { kept() ?: default },
        scope = scope,
        produceFile = { File(dir, name) },
    )

    /**
     * The settings as last saved, once more. A settings.json that cannot be read any more would
     * otherwise start Guard as if it had never been set up: no filter, no limits, no PIN.
     */
    private val settingsCopy = File(dir, "settings.json.copy")
    private val saving = Mutex()

    private val settingsStore = store("settings.json", Settings.serializer(), Settings(), ::copied)
    private val stateStore = store("state.json", State.serializer(), State())
    private val usageStore = store("usage.json", Usage.serializer(), Usage())
    private val timelineStore = store("timeline.json", TimelineRecord.serializer(), TimelineRecord())

    val settings: StateFlow<Settings> = settingsStore.data.stateIn(scope, SharingStarted.Eagerly, Settings())
    val state: StateFlow<State> = stateStore.data.stateIn(scope, SharingStarted.Eagerly, State())
    val usage: StateFlow<Usage> = usageStore.data.stateIn(scope, SharingStarted.Eagerly, Usage())

    init {
        // Settings from a version without a copy, and a copy that is damaged or one change behind.
        scope.launch { runCatching { saving.withLock { keep(readSettings()) } } }
    }

    private fun copied(): Settings? = runCatching { JsonSerializer.json.decodeFromString(Settings.serializer(), settingsCopy.readText()) }.getOrNull()

    private suspend fun keep(s: Settings) = withContext(NonCancellable + Dispatchers.IO) {
        if (copied() == s) return@withContext
        val part = File(dir, "settings.json.copy.tmp")
        try {
            FileOutputStream(part).use {
                it.write(JsonSerializer.json.encodeToString(Settings.serializer(), s).encodeToByteArray())
                it.fd.sync()
            }
            part.renameTo(settingsCopy)
        } catch (_: IOException) {
            part.delete() // the settings themselves are saved; the next start tries again
        }
    }

    suspend fun updateSettings(f: (Settings) -> Settings): Settings = saving.withLock { settingsStore.updateData(f).also { keep(it) } }
    suspend fun updateState(f: (State) -> State): State = stateStore.updateData(f)
    suspend fun updateUsage(f: (Usage) -> Usage): Usage = usageStore.updateData(f)

    /** The foreground record kept without usage access (D3): saved each minute, read when the guard starts. */
    suspend fun saveTimeline(rec: TimelineRecord) {
        timelineStore.updateData { rec }
    }

    suspend fun readTimeline(): TimelineRecord = timelineStore.data.first()

    /** Reads the files (not the cached flows): for code that must see what is stored now. */
    suspend fun readSettings(): Settings = settingsStore.data.first()
    suspend fun readState(): State = stateStore.data.first()
}
