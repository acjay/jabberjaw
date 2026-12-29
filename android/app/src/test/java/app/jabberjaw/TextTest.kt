package app.jabberjaw

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TextTest {
    @Test
    fun readsServerAddresses() {
        assertEquals(DEFAULT_SERVER, normalizeServer("  "))
        assertEquals(
            "https://claude-foo-jabberjaw.alanjay1.workers.dev",
            normalizeServer("claude-foo-jabberjaw.alanjay1.workers.dev/history?x=1"),
        )
        assertEquals("http://localhost:5173", normalizeServer("http://localhost:5173/"))
        assertEquals("https://example.dev", normalizeServer("HTTPS://Example.dev"))
    }

    @Test
    fun findsTheOriginOfAPage() {
        assertEquals("https://jabberjaw.alanjay1.workers.dev", originOf("https://jabberjaw.alanjay1.workers.dev/history?trip=1"))
        assertNull(originOf("data:text/html,hello"))
        assertNull(originOf(null))
    }
}
