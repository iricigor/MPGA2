package online.iric.galleb;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Another app whose photos people choose. It runs in its own process, so its photos take no memory of the app. Only the
 * tests' own classes are there, without Kotlin's library, so this class has to be Java.
 *
 * <p>The address says everything about a photo: {@code content://online.iric.galleb.test.photos/IMG_1.jpg?copy=1&size=100000}.
 * Photos with different numbers for {@code copy} have different fingerprints. {@code sample} names a file to copy, otherwise
 * the photo only has the first bytes of a real one. With {@code told=false} nobody knows the size before the end.
 */
public final class TestPhotos extends ContentProvider {
    private static final byte[] JPEG = {(byte) 0xff, (byte) 0xd8, (byte) 0xff, (byte) 0xe0};
    private static final byte[] HEIC = {0, 0, 0, 16, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0, 0, 0, 0};
    /** A part that readers of HEIC files skip, and JPEG files end before it. It makes every copy different. */
    private static final int MARK = 16;

    private final AtomicInteger opened = new AtomicInteger();

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public String getType(Uri uri) {
        return isHeic(uri) ? "image/heic" : "image/jpeg";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] arguments, String order) {
        MatrixCursor cursor = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        cursor.addRow(new Object[] {uri.getLastPathSegment(), uri.getBooleanQueryParameter("told", true) ? size(uri) : null});
        return cursor;
    }

    /** Tells how many photos were opened so far. */
    @Override
    public Bundle call(String method, String argument, Bundle extras) {
        Bundle answer = new Bundle();
        answer.putInt("opened", opened.get());
        return answer;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        opened.incrementAndGet();
        return openPipeHelper(uri, getType(uri), null, null, (output, photo, type, options, nothing) -> {
            try (OutputStream stream = new FileOutputStream(output.getFileDescriptor())) {
                write(photo, stream);
            } catch (IOException e) {
                // The app no longer wants the photo.
            }
        });
    }

    private static void write(Uri uri, OutputStream output) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        String sample = uri.getQueryParameter("sample");
        if (sample == null) {
            byte[] start = isHeic(uri) ? HEIC : JPEG;
            output.write(start);
            for (long left = size(uri) - MARK - start.length; left > 0; left -= buffer.length) {
                output.write(buffer, 0, (int) Math.min(left, buffer.length));
            }
        } else {
            try (InputStream input = new FileInputStream(sample)) {
                for (int count = input.read(buffer); count >= 0; count = input.read(buffer)) output.write(buffer, 0, count);
            }
        }
        long copy = Long.parseLong(uri.getQueryParameter("copy"));
        output.write(ByteBuffer.allocate(MARK).putInt(MARK).put("free".getBytes(StandardCharsets.US_ASCII)).putLong(copy).array());
    }

    private static long size(Uri uri) {
        String sample = uri.getQueryParameter("sample");
        return sample == null ? Long.parseLong(uri.getQueryParameter("size")) : new File(sample).length() + MARK;
    }

    private static boolean isHeic(Uri uri) {
        return uri.getLastPathSegment().endsWith(".heic");
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] arguments) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int delete(Uri uri, String selection, String[] arguments) {
        throw new UnsupportedOperationException();
    }
}
