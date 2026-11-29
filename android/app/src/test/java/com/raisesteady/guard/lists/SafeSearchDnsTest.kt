package com.raisesteady.guard.lists

import com.raisesteady.guard.TestData
import com.raisesteady.guard.dns.Decision
import com.raisesteady.guard.dns.DnsDecider
import com.raisesteady.guard.dns.FilterSettings
import com.raisesteady.guard.dns.BlockReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.xbill.DNS.DClass
import org.xbill.DNS.Type

/** SafeSearchTest's DNS part: an HTTPS (type 65) or SVCB record could carry normal Google addresses. */
class SafeSearchDnsTest {
    private val decider = DnsDecider(TestData.data.lists, TestData.data.social, TestData.data.helplines)

    @Test fun httpsAndSvcbRecordsOfSearchHostsGetNoData() {
        val s = FilterSettings(ageMin = 9, youtube = YouTubeMode.STRICT)
        for (h in listOf("www.google.com", "www.bing.com", "duckduckgo.com", "www.youtube.com")) {
            assertEquals(65, Type.HTTPS)
            assertEquals(h, Decision.NoData, decider.decide(h, Type.HTTPS, DClass.IN, s))
            assertEquals(h, Decision.NoData, decider.decide(h, Type.SVCB, DClass.IN, s))
        }
    }

    @Test fun searchSuggestionHostsAreBlockedForEveryBand() {
        val hosts = listOf(
            "suggestqueries.google.com", "suggestqueries-clients6.youtube.com", "api.bing.com", "ac.ecosia.org",
            "suggest.yandex.ru", "suggest.yandex.com", "suggest.yandex.com.tr", "SUGGEST.Yandex.Ru.",
        )
        for (age in listOf(3, 6, 9, 13, 16)) {
            val s = FilterSettings(ageMin = age, youtube = if (age < 13) YouTubeMode.STRICT else YouTubeMode.MODERATE)
            for (h in hosts) {
                val d = decider.decide(h, Type.A, DClass.IN, s)
                assertTrue("$h $age", d is Decision.Block && d.reason == BlockReason.SUGGEST)
            }
        }
    }

    @Test fun parentAllowDoesNotLiftSuggestionBlock() {
        val s = FilterSettings(ageMin = 9, youtube = YouTubeMode.STRICT, allow = setOf("bing.com", "yandex.ru"))
        assertTrue(decider.decide("api.bing.com", Type.A, DClass.IN, s) is Decision.Block)
        assertTrue(decider.decide("suggest.yandex.ru", Type.A, DClass.IN, s) is Decision.Block)
    }

    @Test fun searchHostsAndLookAlikesAreNotSuggestHosts() {
        for (h in listOf("www.google.com", "www.bing.com", "duckduckgo.com", "www.ecosia.org", "yandex.ru", "suggest.yandex.evil.com", "notsuggestqueries.google.com", "www.youtube.com")) {
            assertFalse(h, SafeSearch.isSuggestHost(h))
        }
    }
}
