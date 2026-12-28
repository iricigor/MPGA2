package online.iric.galleb.gallery

/** A photo that the user marked. Nobody else can see that. */
data class Favorite(val photo: Photo, val albumId: String, val albumTitle: String)
