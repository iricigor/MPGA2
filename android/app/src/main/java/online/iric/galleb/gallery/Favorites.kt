package online.iric.galleb.gallery

/**
 * A photo that the user marked. Nobody else can see that.
 *
 * @property match how well it shows what the user looks for, if the gallery service guessed that.
 */
data class Favorite(val photo: Photo, val albumId: String, val albumTitle: String, val match: MatchStrength? = null)
