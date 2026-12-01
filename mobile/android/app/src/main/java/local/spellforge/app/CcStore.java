package local.spellforge.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Local, lazily filled copy of Card Conjurer.
 *
 * Requests for Card Conjurer paths (/js, /img, /creator ...) are answered from
 * the phone's storage. A file that isn't there yet is downloaded from Card
 * Conjurer's GitHub (pinned commit), saved, then served, so anything used once
 * keeps working offline. {@link #prefetch} downloads whole folders ahead of time.
 */
public class CcStore {

    /** Same upstream commit the Windows app is pinned to. */
    public static final String REF = "50961f62af7f3bb5a0f1980e241dfe8254962f35";
    private static final String OWNER_REPO = "joshbirnholz/cardconjurer";
    private static final String RAW = "https://raw.githubusercontent.com/" + OWNER_REPO + "/" + REF + "/";

    /** Top-level folders that belong to Card Conjurer. Anything else is ours (Capacitor serves it). */
    private static final Set<String> ROOTS = new HashSet<>(
        Arrays.asList("js", "css", "img", "fonts", "data", "creator", "globalHTML", "core", "print", "converter",
            "askurza", "phyrexian", "gallery", "theme", "legal", "about", "tutorial", "local_art")
    );
    /** Left out of the "essentials" download: big and only needed for specific frames or pages. */
    private static final String[] NOT_CORE = { "img/frames/", "data/", "gallery/", "local_art/", "img/samples/" };

    private static final String INJECT_HEAD =
        "<script src=\"/__spellforge/android-host.js\"></script><script src=\"/__spellforge/bridge-early.js\"></script>";
    private static final String INJECT_BODY =
        "<link rel=\"stylesheet\" href=\"/__spellforge/bridge.css\"><script defer src=\"/__spellforge/bridge.js\"></script>";
    private static final Pattern HAS_HTML = Pattern.compile("<html[\\s>]", Pattern.CASE_INSENSITIVE);
    private static final Pattern HEAD_TAG = Pattern.compile("<head[^>]*>", Pattern.CASE_INSENSITIVE);

    private final Context context;
    private final File root;

    // Prefetch progress, read by the launcher page.
    private volatile boolean running = false;
    private volatile int total = 0;
    private volatile String error = "";
    private final AtomicInteger done = new AtomicInteger();
    private final AtomicInteger failed = new AtomicInteger();
    private final AtomicLong bytes = new AtomicLong();

    public CcStore(Context context) {
        this.context = context;
        this.root = new File(context.getFilesDir(), "cardconjurer");
        //noinspection ResultOfMethodCallIgnored
        root.mkdirs();
    }

    // ------------------------------------------------------------------ request handling

    public WebResourceResponse intercept(WebResourceRequest request) {
        Uri url = request.getUrl();
        String host = url.getHost();
        String path = url.getPath();
        if (host == null || path == null) return null;

        // Card Conjurer loads JSZip from a CDN; serve the bundled copy so it works offline.
        if (host.equals("cdnjs.cloudflare.com") && path.contains("/jszip/")) {
            return asset("public/__spellforge/jszip.min.js", "application/javascript");
        }
        if (!host.equals("localhost")) return null;

        String rel = path.startsWith("/") ? path.substring(1) : path;
        int slash = rel.indexOf('/');
        String first = slash < 0 ? rel : rel.substring(0, slash);
        if (!ROOTS.contains(first)) return null;
        if (rel.contains("..")) return notFound();
        if (rel.endsWith("/")) rel = rel + "index.html";
        else if (slash < 0 || !lastSegment(rel).contains(".")) rel = rel + "/index.html";

        try {
            if (rel.endsWith(".html")) return html(rel, request.getRequestHeaders());
            File f = ensure(rel);
            if (f == null) return notFound();
            return new WebResourceResponse(mime(rel), null, 200, "OK", headers(false), new FileInputStream(f));
        } catch (IOException e) {
            return notFound();
        }
    }

    private WebResourceResponse html(String rel, Map<String, String> requestHeaders) throws IOException {
        File f = ensure(rel);
        if (f == null) return notFound();
        String html = readText(f);
        boolean htmx = false;
        if (requestHeaders != null) for (String k : requestHeaders.keySet()) if (k.equalsIgnoreCase("hx-request")) htmx = true;
        if (!htmx) {
            // Card Conjurer's pages are fragments that its web server wraps in a shared header and footer.
            if (!HAS_HTML.matcher(html).find()) {
                File header = ensure("globalHTML/header.html");
                File footer = ensure("globalHTML/footer.html");
                html = (header != null ? readText(header) : "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body>")
                    + html
                    + (footer != null ? readText(footer) : "</body></html>");
            }
            html = inject(html);
        }
        byte[] body = html.getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers(true), new ByteArrayInputStream(body));
    }

    static String inject(String html) {
        java.util.regex.Matcher m = HEAD_TAG.matcher(html);
        if (m.find()) html = html.substring(0, m.end()) + INJECT_HEAD + html.substring(m.end());
        else html = INJECT_HEAD + html;
        int bodyEnd = html.toLowerCase(Locale.ROOT).lastIndexOf("</body>");
        return bodyEnd >= 0 ? html.substring(0, bodyEnd) + INJECT_BODY + html.substring(bodyEnd) : html + INJECT_BODY;
    }

    /** Returns the local file, downloading it first if needed. Null if unavailable (e.g. offline). */
    public File ensure(String rel) {
        File f = new File(root, rel);
        if (f.isFile() && f.length() > 0) return f;
        return download(rel, f) ? f : null;
    }

    private boolean download(String rel, File target) {
        HttpURLConnection conn = null;
        File tmp = null;
        try {
            StringBuilder url = new StringBuilder(RAW);
            String[] parts = rel.split("/");
            for (int i = 0; i < parts.length; i++) {
                if (i > 0) url.append('/');
                url.append(Uri.encode(parts[i]));
            }
            conn = (HttpURLConnection) new URL(url.toString()).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", "spellforge-android");
            if (conn.getResponseCode() != 200) return false;
            //noinspection ResultOfMethodCallIgnored
            target.getParentFile().mkdirs();
            tmp = new File(target.getParentFile(), target.getName() + ".part" + Thread.currentThread().getId());
            long n = 0;
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[64 * 1024];
                int r;
                while ((r = in.read(buf)) > 0) {
                    out.write(buf, 0, r);
                    n += r;
                }
            }
            bytes.addAndGet(n);
            return tmp.renameTo(target) || target.isFile();
        } catch (IOException e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
            if (tmp != null && tmp.exists()) //noinspection ResultOfMethodCallIgnored
                tmp.delete();
        }
    }

    // ------------------------------------------------------------------ prefetch

    /**
     * Downloads files ahead of time. spec: "core", "all", or comma-separated
     * path prefixes, where "core" means everything except the big folders.
     */
    public synchronized void prefetch(final String spec) {
        if (running) return;
        running = true;
        error = "";
        total = 0;
        done.set(0);
        failed.set(0);
        bytes.set(0);
        new Thread(() -> {
            try {
                List<String> wanted = listFiles(spec);
                total = wanted.size();
                ExecutorService pool = Executors.newFixedThreadPool(6);
                for (final String rel : wanted) {
                    pool.execute(() -> {
                        if (ensure(rel) != null) done.incrementAndGet();
                        else failed.incrementAndGet();
                    });
                }
                pool.shutdown();
                pool.awaitTermination(12, TimeUnit.HOURS);
            } catch (Exception e) {
                error = "Download failed: " + e.getMessage();
            } finally {
                running = false;
            }
        }, "spellforge-prefetch").start();
    }

    private List<String> listFiles(String spec) throws Exception {
        String json = new String(fetch("https://api.github.com/repos/" + OWNER_REPO + "/git/trees/" + REF + "?recursive=1"), StandardCharsets.UTF_8);
        JSONArray tree = new JSONObject(json).getJSONArray("tree");
        List<String> prefixes = new ArrayList<>();
        boolean core = false;
        boolean all = false;
        for (String p : spec.split(",")) {
            p = p.trim();
            if (p.equals("core")) core = true;
            else if (p.equals("all")) all = true;
            else if (!p.isEmpty()) prefixes.add(p);
        }
        List<String> out = new ArrayList<>();
        for (int i = 0; i < tree.length(); i++) {
            JSONObject e = tree.getJSONObject(i);
            if (!"blob".equals(e.optString("type"))) continue;
            String path = e.getString("path");
            int slash = path.indexOf('/');
            if (slash < 0 || !ROOTS.contains(path.substring(0, slash))) continue;
            boolean take = all;
            if (!take && core) {
                take = true;
                for (String skip : NOT_CORE) if (path.startsWith(skip)) take = false;
            }
            if (!take) for (String p : prefixes) if (path.startsWith(p)) take = true;
            if (take && !(new File(root, path).isFile())) out.add(path);
        }
        return out;
    }

    public String status() {
        try {
            JSONObject o = new JSONObject();
            o.put("running", running);
            o.put("total", total);
            o.put("done", done.get());
            o.put("failed", failed.get());
            o.put("bytes", bytes.get());
            o.put("error", error);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    public long[] usage() {
        long[] acc = new long[2];
        walk(root, acc);
        return acc;
    }

    private static void walk(File dir, long[] acc) {
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            if (f.isDirectory()) walk(f, acc);
            else {
                acc[0]++;
                acc[1] += f.length();
            }
        }
    }

    public void clear() {
        deleteTree(root);
        //noinspection ResultOfMethodCallIgnored
        root.mkdirs();
    }

    private static void deleteTree(File f) {
        File[] list = f.listFiles();
        if (list != null) for (File c : list) deleteTree(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    // ------------------------------------------------------------------ helpers

    private static byte[] fetch(String url) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(60000);
        conn.setRequestProperty("User-Agent", "spellforge-android");
        conn.setRequestProperty("Accept", "application/vnd.github+json");
        try (InputStream in = conn.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    private WebResourceResponse asset(String name, String mime) {
        try {
            return new WebResourceResponse(mime, "utf-8", 200, "OK", headers(false), context.getAssets().open(name));
        } catch (IOException e) {
            return null;
        }
    }

    private static String readText(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String lastSegment(String rel) {
        int i = rel.lastIndexOf('/');
        return i < 0 ? rel : rel.substring(i + 1);
    }

    private static Map<String, String> headers(boolean noCache) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        if (noCache) h.put("Cache-Control", "no-cache");
        return h;
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers(true), new ByteArrayInputStream(new byte[0]));
    }

    static String mime(String rel) {
        String name = rel.toLowerCase(Locale.ROOT);
        int dot = name.lastIndexOf('.');
        String ext = dot < 0 ? "" : name.substring(dot + 1);
        switch (ext) {
            case "js": return "application/javascript";
            case "css": return "text/css";
            case "png": return "image/png";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
            case "svg": return "image/svg+xml";
            case "ico": return "image/x-icon";
            case "ttf": return "font/ttf";
            case "otf": return "font/otf";
            case "woff": return "font/woff";
            case "woff2": return "font/woff2";
            case "json": return "application/json";
            case "html": return "text/html";
            case "txt": return "text/plain";
            default: return "application/octet-stream";
        }
    }
}
