package online.iric.galleb.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoSelectionTest {
    @Test
    fun `GPS needs permission then uses the photo picker with originals requested`() {
        assertEquals(PhotoSelection.RequestPermission, photoSelection(true, false))
        assertEquals(PhotoSelection.Originals, photoSelection(true, true, afterRequest = true))
        assertEquals(PhotoSelection.Originals, photoSelection(true, true))
        assertEquals(PhotoSelection.Denied, photoSelection(true, false, afterRequest = true))
        assertEquals(PhotoSelection.Photos, photoSelection(false, false))
        assertEquals(PhotoSelection.Photos, photoSelection(false, true))
    }
}
