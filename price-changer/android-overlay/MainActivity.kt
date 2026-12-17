package com.changeprice.app

import android.Manifest
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.exifinterface.media.ExifInterface
import com.googlecode.tesseract.android.TessBaseAPI
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : TauriActivity() {

    companion object {
        private const val GITHUB_REPO = "lRezaJl/edit-prices-in-image"
        private const val MANIFEST_URL =
            "https://github.com/lRezaJl/edit-prices-in-image/releases/latest/download/update.json"
        private const val GITHUB_API_LATEST_URL =
            "https://api.github.com/repos/lRezaJl/edit-prices-in-image/releases/latest"
    }

    private var appWebView: WebView? = null
    private val bgExecutor = Executors.newSingleThreadExecutor()
    private val updateExecutor = Executors.newSingleThreadExecutor()
    private val ocrLock = Any()
    private val updateCancelled = AtomicBoolean(false)

    private var pendingCameraReqId: String? = null
    private var pendingCameraFile: File? = null
    private var pendingCameraUri: Uri? = null
    private var pendingGalleryReqId: String? = null
    private var pendingInstallApkPath: String? = null

    private lateinit var cameraPermissionLauncher: ActivityResultLauncher<String>
    private lateinit var takePictureLauncher: ActivityResultLauncher<Uri>
    private lateinit var pickGalleryLauncher: ActivityResultLauncher<String>
    private lateinit var installPermissionLauncher: ActivityResultLauncher<Intent>

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        cameraPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            val reqId = pendingCameraReqId
            if (granted && reqId != null) {
                launchCameraIntent(reqId)
            } else if (reqId != null) {
                pendingCameraReqId = null
                rejectJs(reqId, "دسترسی دوربین رد شد. لطفاً مجوز دوربین را در تنظیمات گوشی فعال کنید.")
            }
        }

        takePictureLauncher = registerForActivityResult(
            ActivityResultContracts.TakePicture()
        ) { success ->
            val reqId = pendingCameraReqId ?: return@registerForActivityResult
            val uri = pendingCameraUri
            val file = pendingCameraFile
            pendingCameraReqId = null
            pendingCameraUri = null
            pendingCameraFile = null

            if (!success || uri == null) {
                resolveJs(reqId, "")
                return@registerForActivityResult
            }

            bgExecutor.execute {
                try {
                    val json = readAndNormalizeUriToJson(uri, file?.name ?: "camera_table.jpg")
                    file?.delete()
                    resolveJs(reqId, json)
                } catch (e: Exception) {
                    rejectJs(reqId, "خطا در خواندن عکس دوربین: ${e.message ?: e}")
                }
            }
        }

        pickGalleryLauncher = registerForActivityResult(
            ActivityResultContracts.GetContent()
        ) { uri ->
            val reqId = pendingGalleryReqId ?: return@registerForActivityResult
            pendingGalleryReqId = null

            if (uri == null) {
                resolveJs(reqId, "")
                return@registerForActivityResult
            }

            bgExecutor.execute {
                try {
                    val json = readAndNormalizeUriToJson(uri, "gallery_table.jpg")
                    resolveJs(reqId, json)
                } catch (e: Exception) {
                    rejectJs(reqId, "خطا در خواندن تصویر از گالری: ${e.message ?: e}")
                }
            }
        }

        installPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.StartActivityForResult()
        ) {
            val apkPath = pendingInstallApkPath ?: return@registerForActivityResult
            val apkFile = File(apkPath)
            val canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                packageManager.canRequestPackageInstalls()
            if (canInstall && apkFile.exists()) {
                emitUpdateProgress(
                    "installing",
                    apkFile.length(),
                    apkFile.length(),
                    "مجوز فعال شد. در حال باز کردن نصب‌کننده اندروید..."
                )
                launchApkInstaller(apkFile)
            } else {
                emitUpdateProgress(
                    "needs_permission",
                    apkFile.length(),
                    apkFile.length(),
                    "مجوز نصب از این منبع هنوز فعال نشده است."
                )
            }
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        appWebView = webView
        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            windowInsets
        }
    }

    override fun onDestroy() {
        updateCancelled.set(true)
        bgExecutor.shutdownNow()
        updateExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun launchCameraIntent(reqId: String) {
        try {
            val camDir = File(cacheDir, "camera").apply { mkdirs() }
            val photoFile = File(camDir, "table_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", photoFile)
            pendingCameraReqId = reqId
            pendingCameraFile = photoFile
            pendingCameraUri = uri
            takePictureLauncher.launch(uri)
        } catch (e: Exception) {
            pendingCameraReqId = null
            rejectJs(reqId, "خطا در باز کردن دوربین: ${e.message ?: e}")
        }
    }

    private fun readAndNormalizeUriToJson(uri: Uri, filename: String): String {
        var orientation = ExifInterface.ORIENTATION_NORMAL
        contentResolver.openInputStream(uri)?.use { exifStream ->
            try {
                val exif = ExifInterface(exifStream)
                orientation = exif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL
                )
            } catch (_: Exception) {
            }
        }

        val rawBytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IllegalStateException("فایل تصویر قابل خواندن نیست")

        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
            ?: throw IllegalStateException("فرمت تصویر معتبر نیست")

        val rotated = applyExifRotation(decoded, orientation)
        if (rotated !== decoded) decoded.recycle()

        // Cap extreme camera megapixel images to keep OCR fast & low-memory while staying crisp
        val maxDim = 2400
        val finalBmp = if (rotated.width > maxDim || rotated.height > maxDim) {
            val ratio = minOf(maxDim.toFloat() / rotated.width, maxDim.toFloat() / rotated.height)
            val nw = (rotated.width * ratio).toInt().coerceAtLeast(1)
            val nh = (rotated.height * ratio).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(rotated, nw, nh, true)
            rotated.recycle()
            scaled
        } else {
            rotated
        }

        val out = ByteArrayOutputStream()
        finalBmp.compress(Bitmap.CompressFormat.JPEG, 92, out)
        finalBmp.recycle()

        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        val obj = JSONObject()
        obj.put("base64", b64)
        obj.put("filename", filename)
        return obj.toString()
    }

    private fun applyExifRotation(bitmap: Bitmap, orientation: Int): Bitmap {
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.preScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.preScale(1f, -1f)
            else -> return bitmap
        }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }

    private fun ensureTessDataDir(): File {
        val baseDir = File(filesDir, "tesseract")
        val tessDir = File(baseDir, "tessdata")
        if (!tessDir.exists()) tessDir.mkdirs()

        val assetFiles = assets.list("tessdata") ?: emptyArray()
        for (name in assetFiles) {
            if (!name.endsWith(".traineddata")) continue
            val target = File(tessDir, name)
            if (!target.exists() || target.length() == 0L) {
                assets.open("tessdata/$name").use { input ->
                    FileOutputStream(target).use { output ->
                        input.copyTo(output)
                    }
                }
            }
        }
        return baseDir
    }

    private fun resolveJs(reqId: String, payload: String) {
        val encoded = Base64.encodeToString(payload.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val safeReq = JSONObject.quote(reqId)
        val safePayload = JSONObject.quote(encoded)
        runOnUiThread {
            appWebView?.evaluateJavascript(
                "window.__androidBridgeResolve && window.__androidBridgeResolve($safeReq, $safePayload);",
                null
            )
        }
    }

    private fun rejectJs(reqId: String, errorMsg: String) {
        val encoded = Base64.encodeToString(errorMsg.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val safeReq = JSONObject.quote(reqId)
        val safeErr = JSONObject.quote(encoded)
        runOnUiThread {
            appWebView?.evaluateJavascript(
                "window.__androidBridgeReject && window.__androidBridgeReject($safeReq, $safeErr);",
                null
            )
        }
    }

    private fun emitUpdateProgress(
        stage: String,
        downloadedBytes: Long,
        totalBytes: Long,
        message: String
    ) {
        val percent = if (totalBytes > 0L) {
            ((downloadedBytes * 100L) / totalBytes).coerceIn(0L, 100L).toInt()
        } else {
            0
        }
        val payload = JSONObject().apply {
            put("stage", stage)
            put("downloaded_bytes", downloadedBytes)
            put("total_bytes", totalBytes)
            put("percent", percent)
            put("message", message)
        }.toString()
        val encoded = Base64.encodeToString(payload.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val safePayload = JSONObject.quote(encoded)
        runOnUiThread {
            appWebView?.evaluateJavascript(
                "window.__androidUpdateProgress && window.__androidUpdateProgress($safePayload);",
                null
            )
        }
    }

    private fun getInstalledVersionName(): String {
        return try {
            val pInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getPackageInfo(packageName, 0)
            }
            pInfo.versionName?.trim()?.removePrefix("v")?.removePrefix("V") ?: "2.0.0"
        } catch (_: Exception) {
            "2.0.0"
        }
    }

    private fun validateGitHubHttpsUrl(rawUrl: String) {
        val trimmed = rawUrl.trim()
        if (!trimmed.startsWith("https://")) {
            throw IllegalArgumentException("آدرس دانلود نامعتبر است (باید HTTPS باشد).")
        }
        val parsed = URL(trimmed)
        if (!parsed.userInfo.isNullOrEmpty()) {
            throw IllegalArgumentException("آدرس دانلود نامعتبر است.")
        }
        val host = parsed.host.lowercase(java.util.Locale.US)
        val allowed = host == "github.com" ||
            host == "api.github.com" ||
            host == "objects.githubusercontent.com" ||
            host == "release-assets.githubusercontent.com" ||
            host == "github-releases.githubusercontent.com" ||
            host.endsWith(".githubusercontent.com")
        if (!allowed) {
            throw IllegalArgumentException(
                "دامنه دانلود ($host) خارج از سرور رسمی GitHub است و مسدود شد."
            )
        }
    }

    private fun openHttpsFollowingRedirects(
        initialUrl: String,
        acceptHeader: String? = null,
        connectTimeoutMs: Int = 15000,
        readTimeoutMs: Int = 30000
    ): HttpURLConnection {
        var currentUrl = initialUrl.trim()
        val ua = "PriceChanger/${getInstalledVersionName()} (Android ${Build.VERSION.RELEASE})"
        for (hop in 0 until 10) {
            val urlObj = URL(currentUrl)
            if (!urlObj.protocol.equals("https", ignoreCase = true)) {
                throw IllegalArgumentException("تغییر مسیر ناامن HTTP مجاز نیست.")
            }
            val conn = (urlObj.openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                requestMethod = "GET"
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                setRequestProperty("User-Agent", ua)
                if (!acceptHeader.isNullOrBlank()) {
                    setRequestProperty("Accept", acceptHeader)
                }
            }
            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 || code == 308
            ) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank()) {
                    throw IllegalStateException("پاسخ تغییر مسیر سرور ناقص است.")
                }
                currentUrl = URL(urlObj, loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("تعداد تغییر مسیرهای شبکه بیش از حد مجاز است.")
    }

    private fun isNewerSemver(current: String, latest: String): Boolean {
        fun parse(raw: String): Pair<Triple<Long, Long, Long>, String?>? {
            val clean = raw.trim().removePrefix("v").removePrefix("V")
            val dashIdx = clean.indexOf('-')
            val core = (if (dashIdx >= 0) clean.substring(0, dashIdx) else clean).substringBefore('+')
            val pre = if (dashIdx >= 0) clean.substring(dashIdx + 1).substringBefore('+') else null
            val parts = core.split('.')
            val maj = parts.getOrNull(0)?.toLongOrNull() ?: return null
            val min = parts.getOrNull(1)?.toLongOrNull() ?: 0L
            val pat = parts.getOrNull(2)?.toLongOrNull() ?: 0L
            return Pair(Triple(maj, min, pat), pre)
        }
        val cur = parse(current) ?: return false
        val lat = parse(latest) ?: return false
        val c = cur.first
        val l = lat.first
        if (l.first != c.first) return l.first > c.first
        if (l.second != c.second) return l.second > c.second
        if (l.third != c.third) return l.third > c.third
        return when {
            cur.second != null && lat.second == null -> true
            cur.second == null && lat.second != null -> false
            cur.second != null && lat.second != null -> lat.second!! > cur.second!!
            else -> false
        }
    }

    private fun fetchSha256FromSums(assets: JSONArray, targetFileName: String): String? {
        for (i in 0 until assets.length()) {
            val a = assets.optJSONObject(i) ?: continue
            val name = a.optString("name", "").lowercase(java.util.Locale.US)
            if (name.contains("sha256") && name.endsWith(".txt")) {
                val dl = a.optString("browser_download_url", "")
                if (dl.isBlank()) continue
                return try {
                    validateGitHubHttpsUrl(dl)
                    val conn = openHttpsFollowingRedirects(dl)
                    try {
                        if (conn.responseCode !in 200..299) return null
                        val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                        for (line in body.lineSequence()) {
                            val tokens = line.trim().split(Regex("\\s+"))
                            if (tokens.size >= 2) {
                                val hash = tokens[0].trim()
                                val fname = tokens[1].trimStart('*').trim()
                                if (hash.length == 64 && fname.equals(targetFileName, ignoreCase = true)) {
                                    return hash.lowercase(java.util.Locale.US)
                                }
                            }
                        }
                        null
                    } finally {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    null
                }
            }
        }
        return null
    }

    private fun launchApkInstaller(apkFile: File) {
        val apkUri = FileProvider.getUriForFile(
            this@MainActivity,
            "${packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runOnUiThread {
            startActivity(intent)
        }
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun getOcrStatus(): String {
            val bundled = assets.list("tessdata") ?: emptyArray()
            val langs = bundled
                .filter { it.endsWith(".traineddata") }
                .map { it.removeSuffix(".traineddata") }
            val hasFas = langs.contains("fas")
            val hasEng = langs.contains("eng")
            val msg = when {
                hasFas && hasEng -> "آماده آفلاین (فارسی + انگلیسی)"
                hasFas -> "آماده آفلاین (فارسی)"
                hasEng -> "آماده آفلاین (انگلیسی)"
                else -> "فایل‌های زبانی OCR در APK یافت نشد"
            }
            val obj = JSONObject()
            obj.put("available", langs.isNotEmpty())
            obj.put("binary_path", "tesseract4android (bundled)")
            obj.put("version", "Tesseract4Android 4.9.0")
            obj.put("languages", JSONArray(langs))
            obj.put("has_persian", hasFas)
            obj.put("has_english", hasEng)
            obj.put("message", msg)
            return obj.toString()
        }

        @JavascriptInterface
        fun captureCamera(reqId: String) {
            runOnUiThread {
                val granted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    launchCameraIntent(reqId)
                } else {
                    pendingCameraReqId = reqId
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                }
            }
        }

        @JavascriptInterface
        fun pickGallery(reqId: String) {
            runOnUiThread {
                pendingGalleryReqId = reqId
                pickGalleryLauncher.launch("image/*")
            }
        }

        private fun extractTsvFromTess(tess: TessBaseAPI): Pair<String, Int> {
            // Trigger recognition so ResultIterator is populated
            tess.getUTF8Text()
            val sb = StringBuilder()
            sb.append("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n")
            val iterator = tess.getResultIterator() ?: return Pair(sb.toString(), 0)
            val level = TessBaseAPI.PageIteratorLevel.RIL_WORD
            var wordIdx = 0
            try {
                iterator.begin()
                do {
                    val rawWord = iterator.getUTF8Text(level)
                    val rect = iterator.getBoundingRect(level)
                    val conf = iterator.confidence(level)
                    val clean = rawWord
                        ?.replace('\t', ' ')
                        ?.replace('\r', ' ')
                        ?.replace('\n', ' ')
                        ?.trim()
                    if (!clean.isNullOrEmpty() && rect != null && rect.width() > 0 && rect.height() > 0) {
                        wordIdx++
                        val confStr = String.format(java.util.Locale.US, "%.2f", conf)
                        sb.append("5\t1\t1\t1\t1\t")
                            .append(wordIdx).append('\t')
                            .append(rect.left).append('\t')
                            .append(rect.top).append('\t')
                            .append(rect.width()).append('\t')
                            .append(rect.height()).append('\t')
                            .append(confStr).append('\t')
                            .append(clean).append('\n')
                    }
                } while (iterator.next(level))
            } finally {
                iterator.delete()
            }
            return Pair(sb.toString(), wordIdx)
        }

        @JavascriptInterface
        fun runOcrTsv(reqId: String, base64Png: String, lang: String, psm: Int) {
            bgExecutor.execute {
                synchronized(ocrLock) {
                    var tess: TessBaseAPI? = null
                    var bmp: Bitmap? = null
                    try {
                        val dataDir = ensureTessDataDir()
                        val raw = Base64.decode(base64Png, Base64.DEFAULT)
                        val opts = BitmapFactory.Options().apply {
                            inPreferredConfig = Bitmap.Config.ARGB_8888
                        }
                        bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size, opts)
                            ?: throw IllegalStateException("خطا در بارگذاری تصویر پیش‌پردازش‌شده")

                        val tessLang = if (lang.isBlank()) "fas+eng" else lang
                        tess = TessBaseAPI()
                        if (!tess.init(dataDir.absolutePath, tessLang)) {
                            throw IllegalStateException("موتور Tesseract با زبان $tessLang راه‌اندازی نشد")
                        }

                        tess.pageSegMode = psm
                        tess.setImage(bmp)
                        var (tsv, wordCount) = extractTsvFromTess(tess)

                        // If uniform block mode returned almost no words, retry sparse text mode (PSM 11)
                        if (wordCount < 2 && psm != TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT) {
                            tess.pageSegMode = TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT
                            tess.setImage(bmp)
                            val (sparseTsv, sparseCount) = extractTsvFromTess(tess)
                            if (sparseCount > wordCount) {
                                tsv = sparseTsv
                            }
                        }

                        resolveJs(reqId, tsv)
                    } catch (e: Exception) {
                        rejectJs(reqId, "خطای OCR آفلاین: ${e.message ?: e}")
                    } finally {
                        try { tess?.recycle() } catch (_: Exception) {}
                        try { bmp?.recycle() } catch (_: Exception) {}
                    }
                }
            }
        }

        @JavascriptInterface
        fun saveOrShareFile(
            reqId: String,
            base64Data: String,
            fileName: String,
            mimeType: String,
            shareNow: Boolean
        ) {
            bgExecutor.execute {
                try {
                    val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                    val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_")
                    var savedDisplayPath: String

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val values = ContentValues().apply {
                            put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                            put(MediaStore.Downloads.MIME_TYPE, mimeType)
                            put(
                                MediaStore.Downloads.RELATIVE_PATH,
                                Environment.DIRECTORY_DOWNLOADS + "/PriceChanger"
                            )
                        }
                        val uri = contentResolver.insert(
                            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                            values
                        ) ?: throw IllegalStateException("عدم دسترسی به پوشه Downloads")
                        contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                        savedDisplayPath = "Downloads/PriceChanger/$safeName"
                    } else {
                        val outDir = File(
                            getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir,
                            "PriceChanger"
                        ).apply { mkdirs() }
                        val outFile = File(outDir, safeName)
                        FileOutputStream(outFile).use { it.write(bytes) }
                        savedDisplayPath = outFile.absolutePath
                    }

                    if (shareNow) {
                        val shareDir = File(cacheDir, "shared").apply { mkdirs() }
                        val shareFile = File(shareDir, safeName)
                        FileOutputStream(shareFile).use { it.write(bytes) }
                        val shareUri = FileProvider.getUriForFile(
                            this@MainActivity,
                            "${packageName}.fileprovider",
                            shareFile
                        )
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType
                            putExtra(Intent.EXTRA_STREAM, shareUri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        runOnUiThread {
                            startActivity(Intent.createChooser(intent, "اشتراک‌گذاری $safeName"))
                        }
                    }

                    val res = JSONObject()
                    res.put("path", savedDisplayPath)
                    res.put("bytes_written", bytes.size)
                    resolveJs(reqId, res.toString())
                } catch (e: Exception) {
                    rejectJs(reqId, "خطا در ذخیره/اشتراک فایل: ${e.message ?: e}")
                }
            }
        }

        @JavascriptInterface
        fun shareText(text: String) {
            runOnUiThread {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                startActivity(Intent.createChooser(intent, "اشتراک‌گذاری لیست قیمت"))
            }
        }

        @JavascriptInterface
        fun getAppVersion(): String {
            val obj = JSONObject()
            obj.put("version", getInstalledVersionName())
            obj.put("platform", "android")
            obj.put("arch", Build.SUPPORTED_ABIS.firstOrNull() ?: "aarch64")
            obj.put("repo", GITHUB_REPO)
            obj.put("install_mode", "android")
            return obj.toString()
        }

        @JavascriptInterface
        fun cancelUpdateDownload() {
            updateCancelled.set(true)
        }

        @JavascriptInterface
        fun checkForUpdate(reqId: String) {
            updateExecutor.execute {
                val currentVersion = getInstalledVersionName()
                try {
                    // 1. Primary: rate-limit-free update.json asset from latest release
                    try {
                        val conn = openHttpsFollowingRedirects(MANIFEST_URL)
                        try {
                            if (conn.responseCode in 200..299) {
                                val raw = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                                val manifest = JSONObject(raw)
                                val latestVersion = manifest.optString("version", currentVersion)
                                    .trim().removePrefix("v").removePrefix("V")
                                val platforms = manifest.optJSONObject("platforms")
                                val androidEntry = platforms?.optJSONObject("android-apk")
                                    ?: platforms?.optJSONObject("android")

                                val dlUrl = androidEntry?.optString("url", "")?.takeIf { it.isNotBlank() }
                                if (dlUrl != null) validateGitHubHttpsUrl(dlUrl)

                                val sha = androidEntry?.optString("sha256", "")?.takeIf { it.isNotBlank() }
                                val size = if (androidEntry != null && androidEntry.has("size")) {
                                    androidEntry.optLong("size", 0L).takeIf { it > 0L }
                                } else null
                                val fname = androidEntry?.optString("filename", "")?.takeIf { it.isNotBlank() }
                                    ?: dlUrl?.substringBefore('?')?.substringAfterLast('/')
                                val releaseUrl = manifest.optString("release_url", "")
                                    .takeIf { it.isNotBlank() }
                                    ?: "https://github.com/$GITHUB_REPO/releases/tag/v$latestVersion"

                                val res = JSONObject().apply {
                                    put("current_version", currentVersion)
                                    put("latest_version", latestVersion)
                                    put("update_available", isNewerSemver(currentVersion, latestVersion) && dlUrl != null)
                                    put("release_notes", manifest.optString("notes", ""))
                                    put("published_at", manifest.optString("published_at", "").ifBlank { JSONObject.NULL })
                                    put("release_url", releaseUrl)
                                    put("download_url", dlUrl ?: JSONObject.NULL)
                                    put("sha256", sha ?: JSONObject.NULL)
                                    put("file_size", size ?: JSONObject.NULL)
                                    put("filename", fname ?: JSONObject.NULL)
                                    put("package_kind", if (dlUrl != null) "apk" else JSONObject.NULL)
                                }
                                resolveJs(reqId, res.toString())
                                return@execute
                            }
                        } finally {
                            conn.disconnect()
                        }
                    } catch (_: Exception) {
                        // Fall through to GitHub Releases API
                    }

                    // 2. Fallback: GitHub Releases REST API
                    val apiConn = openHttpsFollowingRedirects(
                        GITHUB_API_LATEST_URL,
                        acceptHeader = "application/vnd.github+json"
                    )
                    try {
                        val code = apiConn.responseCode
                        if (code == 404) {
                            val res = JSONObject().apply {
                                put("current_version", currentVersion)
                                put("latest_version", currentVersion)
                                put("update_available", false)
                                put("release_notes", "")
                                put("published_at", JSONObject.NULL)
                                put("release_url", "https://github.com/$GITHUB_REPO/releases")
                                put("download_url", JSONObject.NULL)
                                put("sha256", JSONObject.NULL)
                                put("file_size", JSONObject.NULL)
                                put("filename", JSONObject.NULL)
                                put("package_kind", JSONObject.NULL)
                            }
                            resolveJs(reqId, res.toString())
                            return@execute
                        }
                        if (code !in 200..299) {
                            throw IllegalStateException("خطای سرور GitHub هنگام بررسی بروزرسانی (کد $code).")
                        }

                        val raw = apiConn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                        val rel = JSONObject(raw)
                        val latestVersion = rel.optString("tag_name", currentVersion)
                            .trim().removePrefix("v").removePrefix("V")
                        val assets = rel.optJSONArray("assets") ?: JSONArray()

                        var chosenApk: JSONObject? = null
                        val prefersArm64 = Build.SUPPORTED_ABIS.any { it.contains("arm64") }
                        for (i in 0 until assets.length()) {
                            val a = assets.optJSONObject(i) ?: continue
                            val name = a.optString("name", "").lowercase(java.util.Locale.US)
                            if (!name.endsWith(".apk")) continue
                            if (chosenApk == null) {
                                chosenApk = a
                            } else if (prefersArm64 && (name.contains("arm64") || name.contains("aarch64"))) {
                                chosenApk = a
                            }
                        }

                        val dlUrl = chosenApk?.optString("browser_download_url", "")?.takeIf { it.isNotBlank() }
                        val fname = chosenApk?.optString("name", "")?.takeIf { it.isNotBlank() }
                        val size = chosenApk?.optLong("size", 0L)?.takeIf { it > 0L }
                        var sha: String? = null
                        if (dlUrl != null) {
                            validateGitHubHttpsUrl(dlUrl)
                            if (fname != null) {
                                sha = fetchSha256FromSums(assets, fname)
                            }
                        }

                        val releaseUrl = rel.optString("html_url", "")
                            .takeIf { it.isNotBlank() }
                            ?: "https://github.com/$GITHUB_REPO/releases/tag/v$latestVersion"

                        val res = JSONObject().apply {
                            put("current_version", currentVersion)
                            put("latest_version", latestVersion)
                            put("update_available", isNewerSemver(currentVersion, latestVersion) && dlUrl != null)
                            put("release_notes", rel.optString("body", ""))
                            put("published_at", rel.optString("published_at", "").ifBlank { JSONObject.NULL })
                            put("release_url", releaseUrl)
                            put("download_url", dlUrl ?: JSONObject.NULL)
                            put("sha256", sha ?: JSONObject.NULL)
                            put("file_size", size ?: JSONObject.NULL)
                            put("filename", fname ?: JSONObject.NULL)
                            put("package_kind", if (dlUrl != null) "apk" else JSONObject.NULL)
                        }
                        resolveJs(reqId, res.toString())
                    } finally {
                        apiConn.disconnect()
                    }
                } catch (e: Exception) {
                    rejectJs(reqId, "خطا در بررسی بروزرسانی: ${e.message ?: e}")
                }
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(
            reqId: String,
            downloadUrl: String,
            expectedSha256: String,
            filename: String
        ) {
            updateExecutor.execute {
                var outFile: File? = null
                try {
                    validateGitHubHttpsUrl(downloadUrl)
                    updateCancelled.set(false)
                    emitUpdateProgress("downloading", 0L, 0L, "در حال اتصال به GitHub برای دانلود APK...")

                    val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
                    updatesDir.listFiles()?.forEach { it.delete() }

                    val rawName = filename.ifBlank {
                        downloadUrl.substringBefore('?').substringAfterLast('/').ifBlank { "PriceChanger-update.apk" }
                    }
                    val safeName = rawName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                        .let { if (it.endsWith(".apk", ignoreCase = true)) it else "$it.apk" }
                    outFile = File(updatesDir, safeName)

                    val conn = openHttpsFollowingRedirects(downloadUrl, readTimeoutMs = 120000)
                    try {
                        val code = conn.responseCode
                        if (code !in 200..299) {
                            throw IllegalStateException("دانلود بروزرسانی ناموفق بود (کد HTTP $code).")
                        }
                        val totalBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                            conn.contentLengthLong.coerceAtLeast(0L)
                        } else {
                            conn.contentLength.toLong().coerceAtLeast(0L)
                        }

                        val digest = MessageDigest.getInstance("SHA-256")
                        val buf = ByteArray(32 * 1024)
                        var downloaded = 0L
                        var lastEmit = 0L

                        BufferedInputStream(conn.inputStream).use { input ->
                            FileOutputStream(outFile).use { output ->
                                while (true) {
                                    if (updateCancelled.get()) {
                                        throw InterruptedException("CANCELLED")
                                    }
                                    val n = input.read(buf)
                                    if (n <= 0) break
                                    output.write(buf, 0, n)
                                    digest.update(buf, 0, n)
                                    downloaded += n.toLong()
                                    val now = System.currentTimeMillis()
                                    if (now - lastEmit >= 100L) {
                                        emitUpdateProgress(
                                            "downloading",
                                            downloaded,
                                            totalBytes,
                                            "در حال دانلود نسخه جدید..."
                                        )
                                        lastEmit = now
                                    }
                                }
                                output.flush()
                            }
                        }

                        val finalTotal = maxOf(totalBytes, downloaded)
                        emitUpdateProgress(
                            "verifying",
                            downloaded,
                            finalTotal,
                            "در حال بررسی سلامت و اصالت فایل APK..."
                        )

                        val cleanExpected = expectedSha256.trim().lowercase(java.util.Locale.US)
                        if (cleanExpected.length == 64) {
                            val actual = digest.digest().joinToString("") { "%02x".format(it) }
                            if (actual != cleanExpected) {
                                outFile.delete()
                                emitUpdateProgress("error", downloaded, finalTotal, "خطای اصالت فایل!")
                                throw SecurityException(
                                    "کد امنیتی SHA-256 فایل دانلودشده مطابقت ندارد. نصب به دلایل امنیتی لغو شد."
                                )
                            }
                        }

                        // Verify APK (ZIP) magic header PK\x03\x04
                        val magic = ByteArray(4)
                        val readMagic = FileInputStream(outFile).use { it.read(magic) }
                        if (readMagic < 4 ||
                            magic[0] != 0x50.toByte() ||
                            magic[1] != 0x4B.toByte() ||
                            magic[2] != 0x03.toByte() ||
                            magic[3] != 0x04.toByte()
                        ) {
                            outFile.delete()
                            throw IllegalStateException("فایل دانلودشده یک بسته نصبی معتبر اندروید (APK) نیست.")
                        }

                        pendingInstallApkPath = outFile.absolutePath

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                            !packageManager.canRequestPackageInstalls()
                        ) {
                            emitUpdateProgress(
                                "needs_permission",
                                downloaded,
                                finalTotal,
                                "برای نصب خودکار، مجوز «نصب برنامه‌های ناشناس» را فعال کنید و برگردید."
                            )
                            val permIntent = Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:$packageName")
                            )
                            runOnUiThread {
                                installPermissionLauncher.launch(permIntent)
                            }
                            val res = JSONObject().apply {
                                put("status", "needs_permission")
                                put(
                                    "message",
                                    "فایل دانلود شد. مجوز نصب برنامه را فعال کنید تا نصب به صورت خودکار ادامه یابد."
                                )
                            }
                            resolveJs(reqId, res.toString())
                            return@execute
                        }

                        emitUpdateProgress(
                            "installing",
                            downloaded,
                            finalTotal,
                            "در حال باز کردن صفحه نصب اندروید..."
                        )
                        launchApkInstaller(outFile)

                        val res = JSONObject().apply {
                            put("status", "installing")
                            put("message", "بسته بروزرسانی آماده نصب است. دکمه Update / بروزرسانی را تایید کنید.")
                        }
                        resolveJs(reqId, res.toString())
                    } finally {
                        conn.disconnect()
                    }
                } catch (e: InterruptedException) {
                    outFile?.delete()
                    emitUpdateProgress("cancelled", 0L, 0L, "دانلود بروزرسانی لغو شد.")
                    rejectJs(reqId, "دانلود بروزرسانی توسط کاربر لغو شد.")
                } catch (e: Exception) {
                    if (e !is SecurityException) {
                        // Keep file only if already verified; otherwise delete partial download
                        if (pendingInstallApkPath != outFile?.absolutePath) {
                            outFile?.delete()
                        }
                    }
                    emitUpdateProgress("error", 0L, 0L, e.message ?: "خطا در بروزرسانی")
                    rejectJs(reqId, "خطا در دانلود یا نصب بروزرسانی: ${e.message ?: e}")
                }
            }
        }

        @JavascriptInterface
        fun installPendingApk(reqId: String) {
            try {
                val apkPath = pendingInstallApkPath
                    ?: throw IllegalStateException("فایل بروزرسانی دانلودشده‌ای یافت نشد.")
                val apkFile = File(apkPath)
                if (!apkFile.exists()) {
                    pendingInstallApkPath = null
                    throw IllegalStateException("فایل موقت بروزرسانی حذف شده است. دوباره دانلود کنید.")
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !packageManager.canRequestPackageInstalls()
                ) {
                    val permIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                    runOnUiThread {
                        installPermissionLauncher.launch(permIntent)
                    }
                    val res = JSONObject().apply {
                        put("status", "needs_permission")
                        put("message", "لطفاً مجوز نصب برنامه از این منبع را فعال کنید.")
                    }
                    resolveJs(reqId, res.toString())
                    return
                }
                launchApkInstaller(apkFile)
                val res = JSONObject().apply {
                    put("status", "installing")
                    put("message", "صفحه نصب اندروید باز شد.")
                }
                resolveJs(reqId, res.toString())
            } catch (e: Exception) {
                rejectJs(reqId, e.message ?: "خطا در اجرای نصب فایل APK")
            }
        }
    }
}
