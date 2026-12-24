package cn.giteemate.app

import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** 暴露给 WebView 的最小原生能力桥接；方法均运行在 WebView 的 JavaBridge 线程 */
class AndroidJSBridge(private val activity: MainActivity) {

    private data class DownloadSession(
        val displayName: String,
        val uri: Uri?,
        val file: File?,
        val out: OutputStream,
    )

    private val downloadSessions = ConcurrentHashMap<String, DownloadSession>()

    private val prefs by lazy {
        val masterKey = MasterKey.Builder(activity)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            activity,
            "gitee_mate_secure",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @JavascriptInterface
    fun getSystemInfo(): String {
        return JSONObject().apply {
            put("platform", "android")
            put("osRelease", Build.VERSION.RELEASE)
            put("sdk", Build.VERSION.SDK_INT)
            put("model", Build.MODEL)
        }.toString()
    }

    @JavascriptInterface
    fun secureGet(key: String): String? = prefs.getString(key, null)

    @JavascriptInterface
    fun secureSet(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    @JavascriptInterface
    fun secureDelete(key: String) {
        prefs.edit().remove(key).apply()
    }

    @JavascriptInterface
    fun secureClear() {
        prefs.edit().clear().apply()
    }

    @JavascriptInterface
    fun isRooted(): Boolean {
        val paths = arrayOf(
            "/system/bin/su", "/system/xbin/su", "/sbin/su", "/data/local/bin/su",
            "/data/local/xbin/su", "/system/sd/xbin/su", "/system/bin/failsafe/su",
        )
        if (paths.any { File(it).exists() }) return true
        return try {
            val process = Runtime.getRuntime().exec(arrayOf("which", "su"))
            process.waitFor() == 0
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun isDebugging(): Boolean {
        val debugFlag = (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        val adbEnabled = try {
            Settings.Global.getInt(activity.contentResolver, Settings.Global.ADB_ENABLED, 0) == 1
        } catch (_: Exception) {
            false
        }
        return debugFlag || adbEnabled
    }

    @JavascriptInterface
    fun setSecureFlag(enabled: Boolean) {
        activity.applySecureFlag(enabled)
    }

    @JavascriptInterface
    fun setSystemBars(dark: Boolean) {
        activity.applySystemBars(dark)
    }

    @JavascriptInterface
    fun shareText(text: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
        activity.startActivity(Intent.createChooser(intent, "分享"))
    }

    private fun resolveFileUri(path: String): Uri? {
        if (path.startsWith("content://")) return Uri.parse(path)
        val file = File(path)
        if (file.exists()) {
            try {
                return FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            } catch (_: Exception) {
                // fall through to MediaStore lookup
            }
        }
        val name = File(path.replace('\\', '/')).name
        if (name.isBlank() || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        return try {
            val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val projection = arrayOf(MediaStore.MediaColumns._ID)
            activity.contentResolver.query(
                collection,
                projection,
                "${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                arrayOf(name),
                "${MediaStore.MediaColumns.DATE_ADDED} DESC",
            )?.use { cursor ->
                if (cursor.moveToFirst()) ContentUris.withAppendedId(collection, cursor.getLong(0)) else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun runOnUi(block: () -> Boolean): Boolean {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return try {
                block()
            } catch (_: Exception) {
                false
            }
        }
        val latch = CountDownLatch(1)
        var result = false
        activity.runOnUiThread {
            result = try {
                block()
            } catch (_: Exception) {
                false
            }
            latch.countDown()
        }
        return try {
            latch.await(3, TimeUnit.SECONDS)
            result
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun shareFile(path: String, mime: String): Boolean {
        val uri = resolveFileUri(path) ?: return false
        return runOnUi {
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = mime.ifBlank { activity.contentResolver.getType(uri) ?: "application/octet-stream" }
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(intent, "分享文件"))
            true
        }
    }

    @JavascriptInterface
    fun openFile(path: String): Boolean {
        val uri = resolveFileUri(path) ?: return false
        return runOnUi {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, activity.contentResolver.getType(uri) ?: "*/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(intent, "打开文件"))
            true
        }
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        activity.requestNotificationPermissionIfNeeded()
    }

    private fun safeFileName(name: String): String {
        val base = name.replace('\\', '/').substringAfterLast('/').trim().ifBlank { "download.bin" }
        return base.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001F]"), "_").take(180)
    }

    private fun uniqueMediaName(fileName: String): String {
        val resolver = activity.contentResolver
        val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        var candidate = fileName
        var index = 1
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val ext = if (dot > 0) fileName.substring(dot) else ""
        while (true) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return candidate
            val exists = try {
                resolver.query(
                    collection,
                    arrayOf(MediaStore.MediaColumns._ID),
                    "${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                    arrayOf(candidate),
                    null,
                )?.use { it.moveToFirst() } ?: false
            } catch (_: Exception) {
                false
            }
            if (!exists) return candidate
            candidate = "$stem ($index)$ext"
            index++
        }
    }

    private fun uniqueFilePath(dir: File, fileName: String): File {
        var candidate = File(dir, fileName)
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val ext = if (dot > 0) fileName.substring(dot) else ""
        var index = 1
        while (candidate.exists()) {
            candidate = File(dir, "$stem ($index)$ext")
            index++
        }
        return candidate
    }

    @JavascriptInterface
    fun beginDownloadFile(id: String, fileName: String, mimeType: String): String {
        return try {
            val safe = safeFileName(fileName)
            val mime = mimeType.ifBlank { "application/octet-stream" }
            downloadSessions.remove(id)?.let { session ->
                try { session.out.close() } catch (_: Exception) {}
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.uri != null) {
                        activity.contentResolver.delete(session.uri, null, null)
                    } else {
                        session.file?.delete()
                    }
                } catch (_: Exception) {}
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = activity.contentResolver
                val displayName = uniqueMediaName(safe)
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return ""
                val out = try { resolver.openOutputStream(uri) } catch (_: Exception) { null }
                if (out == null) {
                    resolver.delete(uri, null, null)
                    return ""
                }
                downloadSessions[id] = DownloadSession(displayName, uri, null, out)
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                File(dir, displayName).absolutePath
            } else {
                val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
                dir.mkdirs()
                val target = uniqueFilePath(dir, safe)
                val out = FileOutputStream(target)
                downloadSessions[id] = DownloadSession(target.name, null, target, out)
                target.absolutePath
            }
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun writeDownloadChunk(id: String, base64: String): Boolean {
        val session = downloadSessions[id] ?: return false
        return try {
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            session.out.write(bytes)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun finishDownloadFile(id: String): String {
        val session = downloadSessions.remove(id) ?: return ""
        return try {
            session.out.flush()
            session.out.close()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.uri != null) {
                val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                activity.contentResolver.update(session.uri, values, null, null)
            }
            val dir = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            } else {
                activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
            }
            File(dir, session.displayName).absolutePath
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun cancelDownloadFile(id: String) {
        val session = downloadSessions.remove(id) ?: return
        try { session.out.close() } catch (_: Exception) {}
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.uri != null) {
                activity.contentResolver.delete(session.uri, null, null)
            } else {
                session.file?.delete()
            }
        } catch (_: Exception) {
            // ignore
        }
    }

    @JavascriptInterface
    fun getDownloadDir(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).absolutePath
        } else {
            (activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir).absolutePath
        }
    }

    @JavascriptInterface
    fun openDownloadDir(): Boolean {
        return runOnUi {
            val attempts = ArrayList<Intent>()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    val docUri = DocumentsContract.buildDocumentUri(
                        "com.android.externalstorage.documents",
                        "primary:${Environment.DIRECTORY_DOWNLOADS}",
                    )
                    attempts.add(
                        Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(docUri, "vnd.android.document/directory")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        },
                    )
                    attempts.add(
                        Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(docUri, "resource/folder")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        },
                    )
                    // 部分 OEM 不支持直接打开目录 URI，回退到系统文件选择器并定位到 Download 目录
                    attempts.add(
                        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            putExtra(DocumentsContract.EXTRA_INITIAL_URI, docUri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        },
                    )
                } catch (_: Exception) {
                    // ignore
                }
            }
            try {
                val dir = File(getDownloadDir())
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", dir)
                attempts.add(
                    Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, "resource/folder")
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    },
                )
            } catch (_: Exception) {
                // ignore
            }
            try {
                val publicDir = Uri.parse("content://com.android.externalstorage.documents/document/primary%3A${Environment.DIRECTORY_DOWNLOADS}")
                attempts.add(
                    Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(publicDir, "vnd.android.document/directory")
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    },
                )
            } catch (_: Exception) {
                // ignore
            }
            for (intent in attempts) {
                try {
                    activity.startActivity(intent)
                    return@runOnUi true
                } catch (_: Exception) {
                    // try next
                }
            }
            false
        }
    }

    @JavascriptInterface
    fun chooseDirectory(): String? = null
}
