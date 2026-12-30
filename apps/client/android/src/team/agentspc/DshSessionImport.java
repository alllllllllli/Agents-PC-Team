package team.agentspc;

import android.content.Context;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.AtomicFile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.DataInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

public final class DshSessionImport {
    private static final int MAX_MANIFEST_BYTES = 64 * 1024;
    private static final int MAX_SESSIONS = 20_000;
    private static final long MAX_TIMESTAMP = 9_007_199_254_740_991L;
    private static final Pattern SESSION_LOG = Pattern.compile(
            "sessions/(?:[^/]+/)?([A-Za-z0-9_-]{1,250})/session\\.v4\\.jsonl(?:\\.zstd)?");

    private DshSessionImport() {}

    private static AtomicFile indexFile(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "dsh-session-index.json"));
    }

    public static synchronized String read(Context context) {
        try {
            return new String(indexFile(context).readFully(), StandardCharsets.UTF_8);
        } catch (FileNotFoundException missing) {
            return "[]";
        } catch (IOException | RuntimeException unreadable) {
            return null;
        }
    }

    public static synchronized int importBackup(Context context, String uriText) {
        try (ParcelFileDescriptor document = context.getContentResolver()
                .openFileDescriptor(Uri.parse(uriText), "r")) {
            if (document == null) return -1;
            // Open the ZIP directory directly on the selected document. Never extract its entries.
            try (ZipFile archive = new ZipFile("/proc/self/fd/" + document.getFd())) {
                Map<String, Long> imported = readBackup(archive);
                if (imported.isEmpty()) return 0;

                // Exports can cover selected workspaces and may be older than a previous import.
                String saved = read(context);
                if (saved == null) return -1;
                JSONArray existing = new JSONArray(saved);
                Map<String, Long> merged = new TreeMap<>();
                for (int i = 0; i < existing.length(); i++) {
                    JSONObject row = existing.getJSONObject(i);
                    merged.put(row.getString("id"), row.getLong("updated_at"));
                }
                imported.forEach((id, time) -> merged.merge(id, time, Math::max));
                if (merged.size() > MAX_SESSIONS) return -1;
                writeIndex(indexFile(context), merged);
                return imported.size();
            }
        } catch (IOException | JSONException | RuntimeException failure) {
            return -1;
        }
    }

    private static Map<String, Long> readBackup(ZipFile archive) throws IOException, JSONException {
        ZipEntry entry = archive.getEntry("manifest.json");
        if (entry == null || entry.getSize() <= 0 || entry.getSize() > MAX_MANIFEST_BYTES) {
            throw new IOException("Missing or invalid backup manifest");
        }
        JSONObject manifest;
        try (InputStream input = archive.getInputStream(entry)) {
            byte[] data = new byte[(int) entry.getSize()];
            new DataInputStream(input).readFully(data);
            if (input.read() != -1) throw new IOException("Invalid backup manifest size");
            manifest = new JSONObject(new String(data, StandardCharsets.UTF_8));
        }
        // JSONObject's typed getters coerce strings and truncate fractional numbers.
        if (!Integer.valueOf(2).equals(manifest.get("schemaVersion"))) {
            throw new IOException("Unsupported backup version");
        }
        Object engine = manifest.get("engineVersion");
        Object count = manifest.getJSONObject("counts").get("sessions");
        if (!(engine instanceof String) || ((String) engine).trim().isEmpty()
                || !(count instanceof Integer) || (int) count < 0) {
            throw new IOException("Unsupported backup manifest");
        }

        Map<String, Long> sessions = new TreeMap<>();
        Enumeration<? extends ZipEntry> entries = archive.entries();
        while (entries.hasMoreElements()) {
            ZipEntry member = entries.nextElement();
            Matcher log = SESSION_LOG.matcher(member.getName());
            if (!log.matches()) continue;
            long time = member.getTime();
            if (time < 0 || time > MAX_TIMESTAMP) throw new IOException("Invalid session timestamp");
            sessions.merge(log.group(1), time, Math::max);
            if (sessions.size() > MAX_SESSIONS) throw new IOException("Too many sessions");
        }
        return sessions;
    }

    private static void writeIndex(AtomicFile file, Map<String, Long> sessions)
            throws IOException, JSONException {
        JSONArray rows = new JSONArray();
        for (Map.Entry<String, Long> session : sessions.entrySet()) {
            rows.put(new JSONObject().put("id", session.getKey()).put("updated_at", session.getValue()));
        }
        FileOutputStream output = file.startWrite();
        try {
            output.write(rows.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
        } catch (IOException | RuntimeException failure) {
            file.failWrite(output);
            throw failure;
        }
    }
}
