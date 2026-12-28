package app.jabberjaw

import org.junit.Assert.assertEquals
import org.junit.Test

class TextTest {
    @Test
    fun speaksEachSentenceAsItCompletes() {
        val chunker = Chunker(minChars = 1)
        assertEquals(listOf<String>(), chunker.push("It stood"))
        assertEquals(listOf("It stood."), chunker.push(". Then the storm"))
        assertEquals(listOf("Then the storm came."), chunker.push(" came. The end."))
        assertEquals(listOf("The end."), chunker.end())
        assertEquals(listOf<String>(), chunker.end())
    }

    @Test
    fun groupsSentencesForAnOpenAiVoice() {
        val chunker = Chunker(minChars = 30)
        assertEquals(listOf<String>(), chunker.push("One short line. "))
        assertEquals(listOf("One short line. And another one here."), chunker.push("And another one here. Tail"))
        assertEquals(listOf("Tail"), chunker.end())
    }

    @Test
    fun keepsClosingQuotesWithTheirSentence() {
        val chunker = Chunker(minChars = 1)
        assertEquals(listOf("“Really?”", "she asked."), chunker.push("“Really?” she asked. "))
    }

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
}
