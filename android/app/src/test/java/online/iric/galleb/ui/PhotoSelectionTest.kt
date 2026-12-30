package online.iric.galleb.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoSelectionTest {
    @Test
    fun `GPS needs permission then uses documents rather than redacted picker URIs`() {
        assertEquals(PhotoSelection.RequestPermission, photoSelection(true, false))
        assertEquals(PhotoSelection.Documents, photoSelection(true, true, afterRequest = true))
        assertEquals(PhotoSelection.Documents, photoSelection(true, true))
        assertEquals(PhotoSelection.Denied, photoSelection(true, false, afterRequest = true))
        assertEquals(PhotoSelection.Photos, photoSelection(false, false))
        assertEquals(PhotoSelection.Photos, photoSelection(false, true))
    }
}
