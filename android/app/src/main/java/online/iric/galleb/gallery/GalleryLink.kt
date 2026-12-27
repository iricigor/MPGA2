package online.iric.galleb.gallery

const val WEBSITE = "https://galleb.iric.online"

/** Where an album, or one photo in it, is found. Knowing the address gives nobody access. */
data class GalleryLink(val albumId: String, val photoId: String? = null) {
    val address: String
        get() = "$WEBSITE/albums/$albumId" + photoId?.let { "/photos/$it" }.orEmpty()

    /** Demo content is gone once the demo that it was added to is closed. */
    val isDemo: Boolean
        get() = albumId.startsWith(DEMO_PREFIX)

    companion object {
        /** Begins the ID of every demo album, here and on the website. */
        const val DEMO_PREFIX = "demo-"

        private const val ID = "([A-Za-z0-9_-]{1,100})"
        private val pattern = Regex("${Regex.escape(WEBSITE)}/albums/$ID(?:/photos/$ID)?/?(?:[?#].*)?")

        /** Null for every address that is not an album or a photo of Galleb. */
        fun parse(address: String?): GalleryLink? {
            val (albumId, photoId) = pattern.matchEntire(address.orEmpty())?.destructured ?: return null
            return GalleryLink(albumId, photoId.ifEmpty { null })
        }
    }
}
