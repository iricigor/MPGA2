package online.iric.galleb.recognition

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import online.iric.galleb.gallery.FaceArea

/*
 * Everything between a photo and its face data except the two models themselves. The website does the same in
 * src/recognition/pipeline.ts, with the same operations in the same order, because the face data of different devices is
 * compared. A change that can change a result therefore needs a new version in FaceModels, on the website and in the API.
 * Android's own scaling is never used, because it does not give the same pixels as a browser.
 */

/** A decoded photo. [colors] holds alpha, red, green and blue of every pixel, row by row, as `Bitmap.getPixels` does. */
class Pixels(val width: Int, val height: Int, val colors: IntArray)

/**
 * A face in pixels of the photo.
 *
 * @property landmarks across and down for the eyes, the tip of the nose and the corners of the mouth.
 */
class DetectedFace(
    val x: Double, val y: Double, val width: Double, val height: Double, val score: Double, val landmarks: DoubleArray,
)

/** Runs a model on one picture whose three colours follow each other. It takes a while, so not on the main thread. */
fun interface Model {
    fun run(input: FloatArray, height: Int, width: Int): Map<String, FloatArray>
}

/** The longer sides in which faces are searched. The small picture shows the faces that fill a photo. */
private val SEARCH_SIDES = listOf(1280, 320)
private val STRIDES = listOf(8, 16, 32)
private const val LEAST_SCORE = 0.7

/** Two frames that share more than this are the same face. */
private const val SAME_FACE = 0.3

/** Faces that are narrower in the photo, in pixels, look too much alike. */
private const val SMALLEST_WIDTH = 24

/** The most faces that Galleb stores for one photo. */
private const val MOST_FACES = 90

/** The smallest side of an area, as a share of the photo. */
private const val SMALLEST_SHARE = 0.005

/** The side of the picture of one face. */
internal const val FACE_SIDE = 112

/** Where SFace expects the landmarks in that picture. */
private val TEMPLATE = doubleArrayOf(38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041)
private const val MOST_SAMPLES = 8

/** Which parts of which pixels make up each pixel of a shorter side. */
private class Shares(from: Int, to: Int) {
    val first = IntArray(to)
    val last = IntArray(to)
    val weights = Array(to) { index ->
        val start = (index.toDouble() * from) / to
        val end = ((index + 1).toDouble() * from) / to
        first[index] = floor(start).toInt()
        last[index] = min(from, ceil(end).toInt()) - 1
        val own = DoubleArray(last[index] - first[index] + 1)
        var total = 0.0
        for (pixel in first[index]..last[index]) {
            val share = min((pixel + 1).toDouble(), end) - max(pixel.toDouble(), start)
            own[pixel - first[index]] = share
            total += share
        }
        for (i in own.indices) own[i] = own[i] / total
        own
    }
}

/** Reduces a photo to a longer side by averaging the pixels. Smaller photos stay as they are. */
fun shrink(photo: Pixels, side: Int): Pixels {
    val longest = max(photo.width, photo.height)
    if (longest <= side) return photo
    val width = max(1, floor((photo.width.toDouble() * side) / longest + 0.5).toInt())
    val height = max(1, floor((photo.height.toDouble() * side) / longest + 0.5).toInt())
    val across = Shares(photo.width, width)
    val down = Shares(photo.height, height)
    val colors = IntArray(width * height)
    val row = DoubleArray(width * 3)
    val sum = DoubleArray(width * 3)
    var read = -1
    for (y in 0 until height) {
        sum.fill(0.0)
        for (from in down.first[y]..down.last[y]) {
            if (from != read) {
                read = from
                for (x in 0 until width) {
                    val own = across.weights[x]
                    var red = 0.0
                    var green = 0.0
                    var blue = 0.0
                    val start = from * photo.width + across.first[x]
                    for (index in own.indices) {
                        val color = photo.colors[start + index]
                        red += own[index] * (color shr 16 and 255)
                        green += own[index] * (color shr 8 and 255)
                        blue += own[index] * (color and 255)
                    }
                    row[3 * x] = red
                    row[3 * x + 1] = green
                    row[3 * x + 2] = blue
                }
            }
            val weight = down.weights[y][from - down.first[y]]
            for (index in sum.indices) sum[index] += weight * row[index]
        }
        for (x in 0 until width) {
            val red = floor(sum[3 * x] + 0.5).toInt()
            val green = floor(sum[3 * x + 1] + 0.5).toInt()
            val blue = floor(sum[3 * x + 2] + 0.5).toInt()
            colors[y * width + x] = (255 shl 24) or (red shl 16) or (green shl 8) or blue
        }
    }
    return Pixels(width, height, colors)
}

/** The picture as YuNet takes it: blue, green, red, with black up to the given size. */
private fun searchInput(picture: Pixels, width: Int, height: Int): FloatArray {
    val input = FloatArray(3 * width * height)
    for (y in 0 until picture.height) {
        for (x in 0 until picture.width) {
            val color = picture.colors[y * picture.width + x]
            val to = y * width + x
            input[to] = (color and 255).toFloat()
            input[to + width * height] = (color shr 8 and 255).toFloat()
            input[to + 2 * width * height] = (color shr 16 and 255).toFloat()
        }
    }
    return input
}

private fun share(value: Double) = min(max(value, 0.0), 1.0)

private fun search(photo: Pixels, side: Int, detector: Model): List<DetectedFace> {
    val picture = shrink(photo, side)
    val width = (picture.width + 31) / 32 * 32
    val height = (picture.height + 31) / 32 * 32
    val found = detector.run(searchInput(picture, width, height), height, width)
    val across = photo.width.toDouble() / picture.width
    val down = photo.height.toDouble() / picture.height
    val faces = mutableListOf<DetectedFace>()
    for (stride in STRIDES) {
        val seen = found.getValue("cls_$stride")
        val certain = found.getValue("obj_$stride")
        val boxes = found.getValue("bbox_$stride")
        val points = found.getValue("kps_$stride")
        val columns = width / stride
        for (index in seen.indices) {
            val score = sqrt(share(seen[index].toDouble()) * share(certain[index].toDouble()))
            if (!(score >= LEAST_SCORE)) continue
            val column = index % columns
            val line = index / columns
            val middleX = (column + boxes[4 * index].toDouble()) * stride
            val middleY = (line + boxes[4 * index + 1].toDouble()) * stride
            val boxWidth = exp(boxes[4 * index + 2].toDouble()) * stride
            val boxHeight = exp(boxes[4 * index + 3].toDouble()) * stride
            val landmarks = DoubleArray(10)
            for (point in 0 until 5) {
                landmarks[2 * point] = (points[10 * index + 2 * point].toDouble() + column) * stride * across
                landmarks[2 * point + 1] = (points[10 * index + 2 * point + 1].toDouble() + line) * stride * down
            }
            faces += DetectedFace(
                x = (middleX - boxWidth / 2) * across, y = (middleY - boxHeight / 2) * down,
                width = boxWidth * across, height = boxHeight * down, score = score, landmarks = landmarks,
            )
        }
    }
    return faces
}

private fun overlap(a: DetectedFace, b: DetectedFace): Double {
    val width = min(a.x + a.width, b.x + b.width) - max(a.x, b.x)
    val height = min(a.y + a.height, b.y + b.height) - max(a.y, b.y)
    if (width <= 0 || height <= 0) return 0.0
    val shared = width * height
    return shared / (a.width * a.height + b.width * b.height - shared)
}

/** All faces that are large enough to be recognised, the clearest first. */
fun findFaces(photo: Pixels, detector: Model): List<DetectedFace> {
    val found = SEARCH_SIDES.flatMapIndexed { index, side ->
        if (index > 0 && max(photo.width, photo.height) <= side) emptyList() else search(photo, side, detector)
    }
    val faces = mutableListOf<DetectedFace>()
    for (face in found.sortedByDescending(DetectedFace::score)) {
        if (faces.all { overlap(face, it) <= SAME_FACE }) faces += face
    }
    return faces.filter { face ->
        val area = faceArea(photo, face)
        face.width >= SMALLEST_WIDTH && area.width >= SMALLEST_SHARE && area.height >= SMALLEST_SHARE
    }.take(MOST_FACES)
}

/** The frame of a face as shares of the photo, without what lies outside. */
fun faceArea(photo: Pixels, face: DetectedFace): FaceArea {
    val left = share(face.x / photo.width)
    val top = share(face.y / photo.height)
    return FaceArea(
        left, top, share((face.x + face.width) / photo.width) - left, share((face.y + face.height) / photo.height) - top,
    )
}

/**
 * Turns, moves and scales a face so that its landmarks lie as close as possible to those of the template, and returns the
 * picture as SFace takes it: red, green, blue. Large faces are averaged from several places per pixel.
 */
fun alignFace(photo: Pixels, landmarks: DoubleArray): FloatArray {
    var meanX = 0.0
    var meanY = 0.0
    var toX = 0.0
    var toY = 0.0
    for (point in 0 until 5) {
        meanX += landmarks[2 * point] / 5
        meanY += landmarks[2 * point + 1] / 5
        toX += TEMPLATE[2 * point] / 5
        toY += TEMPLATE[2 * point + 1] / 5
    }
    var size = 0.0
    var along = 0.0
    var turned = 0.0
    for (point in 0 until 5) {
        val x = TEMPLATE[2 * point] - toX
        val y = TEMPLATE[2 * point + 1] - toY
        val photoX = landmarks[2 * point] - meanX
        val photoY = landmarks[2 * point + 1] - meanY
        size += x * x + y * y
        along += x * photoX + y * photoY
        turned += x * photoY - y * photoX
    }
    val p = along / size
    val q = turned / size
    val startX = meanX - p * toX + q * toY
    val startY = meanY - q * toX - p * toY
    val samples = min(MOST_SAMPLES, max(1, ceil(sqrt(p * p + q * q)).toInt()))
    val face = FloatArray(3 * FACE_SIDE * FACE_SIDE)
    val sum = DoubleArray(3)
    // Everything outside the photo is black.
    fun add(x: Int, y: Int, weight: Double) {
        if (x < 0 || y < 0 || x >= photo.width || y >= photo.height) return
        val color = photo.colors[y * photo.width + x]
        sum[0] += weight * (color shr 16 and 255)
        sum[1] += weight * (color shr 8 and 255)
        sum[2] += weight * (color and 255)
    }
    for (row in 0 until FACE_SIDE) {
        for (column in 0 until FACE_SIDE) {
            sum.fill(0.0)
            for (down in 0 until samples) {
                val y = row + (down + 0.5) / samples - 0.5
                for (across in 0 until samples) {
                    val x = column + (across + 0.5) / samples - 0.5
                    val photoX = p * x - q * y + startX
                    val photoY = q * x + p * y + startY
                    val left = floor(photoX)
                    val top = floor(photoY)
                    val right = photoX - left
                    val below = photoY - top
                    add(left.toInt(), top.toInt(), (1 - right) * (1 - below))
                    add(left.toInt() + 1, top.toInt(), right * (1 - below))
                    add(left.toInt(), top.toInt() + 1, (1 - right) * below)
                    add(left.toInt() + 1, top.toInt() + 1, right * below)
                }
            }
            val to = row * FACE_SIDE + column
            for (color in 0 until 3) face[to + color * FACE_SIDE * FACE_SIDE] = (sum[color] / (samples * samples)).toFloat()
        }
    }
    return face
}

/**
 * The answer of SFace in 128 whole numbers from -127 to 127, so that every device compares it exactly alike.
 *
 * @throws IllegalArgumentException when the answer is not usable.
 */
fun toFaceData(answer: FloatArray): FaceData {
    var largest = 0.0
    for (value in answer) largest = max(largest, abs(value.toDouble()))
    require(answer.size == FaceData.SIZE && largest > 0 && largest.isFinite()) { "The face could not be read." }
    return FaceData(ByteArray(FaceData.SIZE) { floor((answer[it].toDouble() / largest) * 127 + 0.5).toInt().toByte() })
}

fun readFace(photo: Pixels, face: DetectedFace, recognizer: Model): FaceData =
    toFaceData(recognizer.run(alignFace(photo, face.landmarks), FACE_SIDE, FACE_SIDE).getValue("fc1"))
