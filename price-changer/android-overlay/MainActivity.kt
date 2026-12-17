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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

class MainActivity : TauriActivity() {

    private var appWebView: WebView? = null
    private val bgExecutor = Executors.newSingleThreadExecutor()
    private val ocrLock = Any()

    private var pendingCameraReqId: String? = null
    private var pendingCameraFile: File? = null
    private var pendingCameraUri: Uri? = null
    private var pendingGalleryReqId: String? = null

    private lateinit var cameraPermissionLauncher: ActivityResultLauncher<String>
    private lateinit var takePictureLauncher: ActivityResultLauncher<Uri>
    private lateinit var pickGalleryLauncher: ActivityResultLauncher<String>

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
        bgExecutor.shutdownNow()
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
    }
}
