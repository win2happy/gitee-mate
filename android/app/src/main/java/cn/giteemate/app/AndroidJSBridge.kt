package cn.giteemate.app

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONObject
import java.io.File

/** 暴露给 WebView 的最小原生能力桥接；方法均运行在 WebView 的 JavaBridge 线程 */
class AndroidJSBridge(private val activity: MainActivity) {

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
    fun shareText(text: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
        activity.startActivity(Intent.createChooser(intent, "分享"))
    }

    @JavascriptInterface
    fun shareFile(path: String, mime: String) {
        val file = File(path)
        if (!file.exists()) return
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime.ifBlank { "application/octet-stream" }
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(intent, "分享文件"))
    }

    @JavascriptInterface
    fun openFile(path: String) {
        val file = File(path)
        if (!file.exists()) return
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, activity.contentResolver.getType(uri) ?: "*/*")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(intent, "打开文件"))
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        activity.requestNotificationPermissionIfNeeded()
    }

    @JavascriptInterface
    fun getDownloadDir(): String {
        val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
        return dir.absolutePath
    }

    @JavascriptInterface
    fun chooseDirectory(): String? = null
}
