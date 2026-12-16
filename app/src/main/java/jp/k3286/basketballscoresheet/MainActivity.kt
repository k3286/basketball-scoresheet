package jp.k3286.basketballscoresheet

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.MobileAds
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import java.io.ByteArrayOutputStream
import org.json.JSONArray
import org.json.JSONObject

/**
 * バスケ スコアシート
 *
 * 単一 Activity + WebView の構成です。
 * スコアシート本体（入力 UI・公式シート描画・印刷用 CSS）は
 * assets/scoresheet/ 以下の HTML/CSS/JS で実装し、WebView では
 * できないことだけをブリッジで Android 側へ委ねます：
 * 印刷（PrintBridge）、音声認識（VoiceBridge）、ファイル保存
 * （SaveBridge）、メンバー表 OCR（OcrBridge）、バックアップ
 * 読み込み（BackupBridge）、画面のスリープ防止（ScreenBridge）、
 * シート共有（ShareBridge）。
 * データは WebView の localStorage に自動保存されます。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var voiceBridge: VoiceBridge? = null
    private var saveBridge: SaveBridge? = null
    private var ocrBridge: OcrBridge? = null
    private var backupBridge: BackupBridge? = null
    private var bgBridge: BgBridge? = null
    private var adView: AdView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        // targetSdk 35 以降はエッジツーエッジが強制され、adjustResize も
        // 効かないため、システムバーとキーボード（IME）のインセットを
        // ルートビューのパディングとして適用する。キーボード分を含めないと
        // WebView がキーボードの裏まで広がり、横向き入力時に入力欄が
        // キーボードに隠れてしまう（v1.65で修正、かんたん動画コーチv42と同じ方式）。
        val rootView = webView.parent as? View
        if (rootView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(rootView) { v, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                v.setPadding(
                    bars.left,
                    bars.top,
                    bars.right,
                    maxOf(bars.bottom, ime.bottom)
                )
                insets
            }
            ViewCompat.requestApplyInsets(rootView)
        }
        webView.webViewClient = WebViewClient()
        // JavaScript の confirm()/alert() を Android のダイアログで表示する。
        // これが無いと WebView では confirm() が常に false を返してしまい、
        // 確認が必要な操作（クォーター切替時のスコア確認、「新しい試合」、
        // 記録の削除など）がスマホでは一切できなくなる。
        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setNegativeButton("キャンセル") { _, _ -> result?.cancel() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setOnCancelListener { result?.confirm() }
                    .show()
                return true
            }
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage による自動保存
            builtInZoomControls = true
            displayZoomControls = false
            loadWithOverviewMode = true
            useWideViewPort = true
        }
        // JavaScript から印刷フレームワークを呼び出すためのブリッジ
        webView.addJavascriptInterface(PrintBridge(this, webView), "AndroidPrint")
        // JavaScript から音声認識を呼び出すためのブリッジ
        val vb = VoiceBridge(this, webView)
        voiceBridge = vb
        webView.addJavascriptInterface(vb, "AndroidVoice")
        // JavaScript からファイル（画像・PDF）を端末へ保存するためのブリッジ
        val sb = SaveBridge(this, webView)
        saveBridge = sb
        webView.addJavascriptInterface(sb, "AndroidSave")
        // JavaScript からメンバー表のOCR取り込みを呼び出すためのブリッジ
        val ob = OcrBridge(this, webView)
        ocrBridge = ob
        webView.addJavascriptInterface(ob, "AndroidOcr")
        // JavaScript からバックアップファイルの読み込みを呼び出すためのブリッジ
        val bb = BackupBridge(this, webView)
        backupBridge = bb
        webView.addJavascriptInterface(bb, "AndroidBackup")
        // JavaScript から画面のスリープ防止を切り替えるためのブリッジ
        webView.addJavascriptInterface(ScreenBridge(this), "AndroidScreen")
        // JavaScript からシート（PDF・画像）を他アプリへ共有するためのブリッジ
        webView.addJavascriptInterface(ShareBridge(this), "AndroidShare")
        // JavaScript から背景用の写真を選ぶためのブリッジ
        val gb = BgBridge(this, webView)
        bgBridge = gb
        webView.addJavascriptInterface(gb, "AndroidBg")
        // JavaScript から Play ストアの自アプリページを開くためのブリッジ（更新のお知らせ用）
        webView.addJavascriptInterface(UpdateBridge(this), "AndroidUpdate")

        webView.addJavascriptInterface(AdBridge(this), "AndroidAd")
        webView.addJavascriptInterface(BillingBridge(this), "AndroidBilling")
        setupBannerAd()
        setupBilling()
        webView.loadUrl("file:///android_asset/scoresheet/index.html")
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == SaveBridge.REQUEST_CREATE_DOCUMENT) {
            saveBridge?.handleCreateDocumentResult(resultCode, data)
        }
        if (requestCode == OcrBridge.REQUEST_OCR_CAPTURE) {
            ocrBridge?.handleCaptureResult(resultCode)
        }
        if (requestCode == OcrBridge.REQUEST_OCR_PICK) {
            ocrBridge?.handlePickResult(resultCode, data)
        }
        if (requestCode == BackupBridge.REQUEST_PICK_BACKUP) {
            backupBridge?.handlePickResult(resultCode, data)
        }
        if (requestCode == BgBridge.REQUEST_PICK_BG) {
            bgBridge?.handlePickResult(resultCode, data)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == VoiceBridge.REQUEST_RECORD_AUDIO) {
            val granted = grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                voiceBridge?.startListening()
            } else {
                // 権限が拒否されたら JS 側へエラーとして伝える
                voiceBridge?.notifyError(VoiceBridge.ERROR_PERMISSION_DENIED)
            }
        }
    }

    /**
     * 画面下部に出す AdMob バナーを用意する。
     * 広告の初期化や読み込みに失敗しても、アプリ本体はそのまま使える。
     */
    private fun setupBannerAd() {
        try {
            MobileAds.initialize(this) { }
            val container = findViewById<FrameLayout>(R.id.adContainer)
            val banner = AdView(this)
            banner.adUnitId = BANNER_UNIT_ID
            val widthDp = (resources.displayMetrics.widthPixels /
                resources.displayMetrics.density).toInt()
            banner.setAdSize(
                AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(this, widthDp)
            )
            container.addView(
                banner,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER
                )
            )
            adView = banner
            banner.loadAd(AdRequest.Builder().build())
        } catch (e: Exception) {
            // 広告が出なくても本体は止めない
            adView = null
        }
    }

    /** バナー枠ごと表示・非表示を切り替える（JS の AdBridge から呼ばれる） */
    fun setBannerVisible(visible: Boolean) {
        val show = visible && !adsRemoved
        runOnUiThread {
            val container = findViewById<FrameLayout>(R.id.adContainer)
            container.visibility = if (show) View.VISIBLE else View.GONE
            if (show) adView?.resume() else adView?.pause()
        }
    }

    override fun onPause() {
        adView?.pause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        adView?.resume()
    }

    override fun onDestroy() {
        voiceBridge?.release()
        adView?.destroy()
        adView = null
        billingClient?.endConnection()
        billingClient = null
        super.onDestroy()
    }

    companion object {
        // AdMob バナー広告ユニットID
        private const val BANNER_UNIT_ID = "ca-app-pub-9693378212132122/3495115074"
        // 広告を消す買い切り商品ID（Play Console に同IDで登録する）
        private const val REMOVE_ADS_PRODUCT_ID = "remove_ads"
        private const val PREFS_NAME = "scoresheet_prefs"
        private const val PREF_ADS_REMOVED = "ads_removed"
    }


    /* ---------- 広告を消す買い切り（Google Play Billing） ----------
       商品IDは REMOVE_ADS_PRODUCT_ID。Play Console に同IDの買い切り商品を
       登録するまでは購入画面は開かず、案内メッセージだけ出す（落ちない）。
       購入状態は起動時に queryPurchases で確認し、結果を JS へ通知する。
       前回購入済みだった場合は SharedPreferences のキャッシュで
       起動直後から広告を出さない。 */
    private var billingClient: BillingClient? = null
    private var adsRemoved: Boolean = false
    private var removeAdsProduct: ProductDetails? = null

    private fun setupBilling() {
        adsRemoved = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(PREF_ADS_REMOVED, false)
        if (adsRemoved) setBannerVisible(false)
        try {
            val client = BillingClient.newBuilder(this)
                .setListener { result, purchases ->
                    if (result.responseCode ==
                        BillingClient.BillingResponseCode.OK &&
                        purchases != null
                    ) {
                        purchases.forEach { handlePurchase(it) }
                    } else if (result.responseCode ==
                        BillingClient.BillingResponseCode.USER_CANCELED
                    ) {
                        // キャンセルも知らせる（JS側の処理中表示を終わらせるため）
                        notifyBillingMessage("購入をキャンセルしました。")
                    } else {
                        notifyBillingMessage("購入手続きが完了しませんでした。時間をおいてお試しください。")
                    }
                }
                .enablePendingPurchases(
                    PendingPurchasesParams.newBuilder()
                        .enableOneTimeProducts().build()
                )
                .build()
            billingClient = client
            connectBilling { queryRemoveAdsState() }
        } catch (e: Exception) {
            // 課金が使えなくても本体は止めない
            billingClient = null
        }
    }

    private fun connectBilling(onFail: () -> Unit = {}, onReady: () -> Unit) {
        val client = billingClient
        if (client == null) { onFail(); return }
        if (client.isReady) { onReady(); return }
        client.startConnection(object :
            BillingClientStateListener {
            override fun onBillingSetupFinished(
                result: BillingResult
            ) {
                if (result.responseCode ==
                    BillingClient.BillingResponseCode.OK
                ) onReady() else onFail()
            }
            override fun onBillingServiceDisconnected() { /* 次回操作時に再接続 */ }
        })
    }

    /**
     * 購入状態と商品価格を確認して JS へ通知する（起動時・復元時）。
     * reportRestore=true（「購入を復元」ボタン）のときは、確認が終わってから
     * 結果（復元できた／購入が見つからない／確認できない理由）を必ず知らせる。
     */
    private fun queryRemoveAdsState(reportRestore: Boolean = false) {
        val client = billingClient
        if (client == null) {
            if (reportRestore) notifyBillingMessage(
                "購入状態を確認できませんでした。アプリを再起動してお試しください。")
            return
        }
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        client.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode ==
                BillingClient.BillingResponseCode.OK
            ) {
                val owned = purchases.any {
                    it.products.contains(REMOVE_ADS_PRODUCT_ID) &&
                        it.purchaseState ==
                        Purchase.PurchaseState.PURCHASED
                }
                purchases.forEach { handlePurchase(it) }
                if (!owned) setAdsRemoved(false)
                if (reportRestore) notifyBillingMessage(
                    if (owned)
                        "購入を復元しました。広告は表示されません。"
                    else
                        "購入が見つかりませんでした。このGoogleアカウントでの購入履歴がありません。"
                )
            } else if (reportRestore) {
                notifyBillingMessage(
                    "購入状態を確認できませんでした。" +
                        billingErrorHint(result.responseCode) +
                        "時間をおいてお試しください。"
                )
            }
        }
        val productParams = QueryProductDetailsParams.newBuilder()
            .setProductList(listOf(
                QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(REMOVE_ADS_PRODUCT_ID)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
            )).build()
        client.queryProductDetailsAsync(productParams) { result, details ->
            if (result.responseCode ==
                BillingClient.BillingResponseCode.OK
            ) {
                removeAdsProduct = details.productDetailsList.firstOrNull()
                val price = removeAdsProduct?.oneTimePurchaseOfferDetailsList?.firstOrNull()?.formattedPrice
                if (price != null) {
                    runOnUiThread {
                        webView.evaluateJavascript(
                            "window.__onRemoveAdsPrice && window.__onRemoveAdsPrice(" +
                                JSONObject.quote(price) + ")", null
                        )
                    }
                }
            }
        }
    }

    /** 課金エラーの理由を、利用者に分かる短い言葉にする */
    private fun billingErrorHint(code: Int): String = when (code) {
        BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE,
        BillingClient.BillingResponseCode.NETWORK_ERROR ->
            "通信できませんでした。"
        BillingClient.BillingResponseCode.BILLING_UNAVAILABLE ->
            "この端末ではGoogle Playの購入を利用できません。"
        BillingClient.BillingResponseCode.USER_CANCELED ->
            "キャンセルされました。"
        else -> ""
    }

    private fun handlePurchase(purchase: Purchase) {
        if (!purchase.products.contains(REMOVE_ADS_PRODUCT_ID)) return
        if (purchase.purchaseState !=
            Purchase.PurchaseState.PURCHASED
        ) return
        setAdsRemoved(true)
        if (!purchase.isAcknowledged) {
            val ackParams = AcknowledgePurchaseParams
                .newBuilder().setPurchaseToken(purchase.purchaseToken).build()
            billingClient?.acknowledgePurchase(ackParams) { }
        }
    }

    private fun setAdsRemoved(removed: Boolean) {
        adsRemoved = removed
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean(PREF_ADS_REMOVED, removed).apply()
        runOnUiThread {
            if (removed) setBannerVisible(false)
            webView.evaluateJavascript(
                "window.__onAdsRemoved && window.__onAdsRemoved(" + removed + ")", null
            )
        }
    }

    private fun notifyBillingMessage(msg: String) {
        runOnUiThread {
            webView.evaluateJavascript(
                "window.__onBillingMessage && window.__onBillingMessage(" +
                    JSONObject.quote(msg) + ")", null
            )
        }
    }

    /** 「広告を消す」ボタンから呼ばれる。商品未登録・接続不可でも落ちない */
    fun buyRemoveAds() {
        if (adsRemoved) {
            setAdsRemoved(true)
            notifyBillingMessage("購入済みです。広告は表示されません。")
            return
        }
        connectBilling(onFail = {
            notifyBillingMessage("現在購入できません。時間をおいてお試しください。")
        }) {
            val client = billingClient
            val product = removeAdsProduct
            if (client == null || product == null) {
                // 商品が未登録、または価格取得がまだの場合
                queryRemoveAdsState()
                notifyBillingMessage("現在購入できません。時間をおいてお試しください。")
                return@connectBilling
            }
            val flowParams = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(listOf(
                    BillingFlowParams.ProductDetailsParams
                        .newBuilder().setProductDetails(product).build()
                )).build()
            runOnUiThread { client.launchBillingFlow(this, flowParams) }
        }
    }

    /** 「購入を復元」ボタンから呼ばれる */
    fun restorePurchases() {
        connectBilling(onFail = {
            notifyBillingMessage("購入状態を確認できませんでした。時間をおいてお試しください。")
        }) {
            queryRemoveAdsState(reportRestore = true)
        }
    }

    /**
     * JavaScript 側の window.AndroidBilling.buyRemoveAds() /
     * restorePurchases() から呼ばれるブリッジ。
     */
    class BillingBridge(private val context: Context) {
        @JavascriptInterface
        fun buyRemoveAds() {
            (context as? MainActivity)?.buyRemoveAds()
        }
        @JavascriptInterface
        fun restorePurchases() {
            (context as? MainActivity)?.restorePurchases()
        }
    }

    /**
     * JavaScript 側の window.AndroidAd.setBannerVisible(true/false) から呼ばれ、
     * バナー広告枠の表示・非表示を切り替えるブリッジ。
     * 試合情報タブと設定タブ（試合一覧画面含む）のときだけ true が来る。
     * 記録・修正・スコアシート・選手登録タブでは隠す。
     */
    class AdBridge(private val context: Context) {
        @JavascriptInterface
        fun setBannerVisible(visible: Boolean) {
            (context as? MainActivity)?.setBannerVisible(visible)
        }
    }

    /**
     * JavaScript 側の window.AndroidPrint.printSheet() から呼ばれ、
     * WebView の内容（印刷用 CSS で公式シートのみ表示）を
     * Android 標準の印刷ダイアログ（A4）へ渡します。
     */
    class PrintBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        @JavascriptInterface
        fun printSheet() {
            (context as? Activity)?.runOnUiThread {
                val printManager =
                    context.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val adapter = webView.createPrintDocumentAdapter("バスケ スコアシート")
                val attributes = PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                    .build()
                printManager.print("バスケ スコアシート", adapter, attributes)
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidVoice.startRecognition() から呼ばれ、
     * Android 標準の音声認識（SpeechRecognizer）で日本語の発話を取得し、
     * 結果を window.onVoiceResult(text) / window.onVoiceError(code) で返す。
     * WebView 単体では音声認識が動かないためのネイティブブリッジ。
     * 記録タブのトグル式音声入力に合わせて、停止（stopRecognition）と
     * 振動フィードバック（vibrate）も提供する。
     *
     * 権限要求はプロジェクトに androidx が無いため、framework の
     * Activity.requestPermissions（API 23+、minSdk 26 なので問題なし）を使う。
     */
    class VoiceBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            const val REQUEST_RECORD_AUDIO = 1001
            const val ERROR_PERMISSION_DENIED = -1
            const val ERROR_RECOGNIZER_UNAVAILABLE = -2
        }

        private var recognizer: SpeechRecognizer? = null

        @JavascriptInterface
        fun startRecognition() {
            val activity = context as? Activity ?: return
            // SpeechRecognizer の生成・開始と権限要求はメインスレッドで行う
            activity.runOnUiThread {
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                ) {
                    startListening()
                } else {
                    activity.requestPermissions(
                        arrayOf(Manifest.permission.RECORD_AUDIO),
                        REQUEST_RECORD_AUDIO
                    )
                }
            }
        }

        /**
         * JavaScript 側から認識を止める（記録タブで聞き取りを終了したとき）。
         * 認識済みの結果は既に JS へ渡っている前提で、進行中の発話は破棄する。
         */
        @JavascriptInterface
        fun stopRecognition() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                destroyRecognizer()
            }
        }

        /**
         * 振動フィードバック。navigator.vibrate は Android WebView では
         * true を返すのに実際には振動しないことがあるため、アプリ内では
         * JavaScript 側から常にこちらを使う（聞き取り開始時と記録成功時）。
         *
         * Vibrator の取得は、API 31+ では VibratorManager 経由にする
         * （旧来の VIBRATOR_SERVICE 経由は端末によって確実でないため）。
         * あわせて hasVibrator() でモーターの有無を確認してから鳴らす。
         */
        @JavascriptInterface
        fun vibrate(ms: Long) {
            try {
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE)
                        as? VibratorManager)?.defaultVibrator
                } else {
                    @Suppress("DEPRECATION")
                    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                } ?: return
                if (!vibrator.hasVibrator()) return
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(
                        VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE)
                    )
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(ms)
                }
            } catch (e: Exception) {
                // 振動できない端末では何もしない
            }
        }

        /** 権限が許可された状態で認識を開始する。メインスレッドで呼ぶこと。 */
        fun startListening() {
            val activity = context as? Activity ?: return
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
                return
            }
            // 認識中にもう一度呼ばれた場合は、前の認識を破棄してやり直す
            destroyRecognizer()
            val r = SpeechRecognizer.createSpeechRecognizer(activity)
            recognizer = r
            r.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onError(error: Int) {
                    notifyError(error)
                }

                override fun onResults(results: Bundle?) {
                    val texts =
                        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val text = texts?.firstOrNull().orEmpty()
                    if (text.isNotEmpty()) {
                        notifyResult(text)
                    } else {
                        notifyError(SpeechRecognizer.ERROR_NO_MATCH)
                    }
                }
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            try {
                r.startListening(intent)
            } catch (e: Exception) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
            }
        }

        /** Activity 破棄時に認識を止めてリソースを解放する */
        fun release() {
            destroyRecognizer()
        }

        private fun destroyRecognizer() {
            try {
                recognizer?.cancel()
                recognizer?.destroy()
            } catch (e: Exception) {
                // 破棄時の例外は無視する
            }
            recognizer = null
        }

        private fun notifyResult(text: String) {
            val js = "window.onVoiceResult && window.onVoiceResult(" +
                JSONObject.quote(text) + ")"
            evalJs(context, webView, js)
        }

        fun notifyError(code: Int) {
            val js = "window.onVoiceError && window.onVoiceError(" + code + ")"
            evalJs(context, webView, js)
        }
    }

    /**
     * JS から分割送信されるファイル（base64）を受けて一時ファイルへ
     * 書きためる共通部品。保存（SaveBridge）と共有（ShareBridge）で共用する。
     * シート画像・PDFは1〜2MBあるため、一括の文字列受け渡しや
     * メモリ保持に頼らない（保存先選択中に画面が作り直されても
     * 一時ファイルが残るので、書き込みを続けられる）。
     */
    class ChunkedFileReceiver(private val context: Context, private val subDir: String) {
        var fileName: String = ""
            private set
        var mimeType: String = ""
            private set
        private var file: java.io.File? = null
        private var out: java.io.FileOutputStream? = null

        /** 表示用ファイル名として安全な形にする（パス区切り・制御文字を除く） */
        fun safeName(name: String): String {
            val cleaned = name.replace(Regex("[/\\\\\\u0000-\\u001f]"), "_").trim()
            return if (cleaned.isEmpty()) "scoresheet" else cleaned
        }

        @Synchronized
        fun begin(name: String, mime: String): Boolean {
            abort()
            return try {
                val dir = java.io.File(context.cacheDir, subDir)
                if (!dir.exists()) dir.mkdirs()
                val f = java.io.File(dir, "pending-" + System.currentTimeMillis() + ".bin")
                out = java.io.FileOutputStream(f)
                file = f
                fileName = safeName(name)
                mimeType = if (mime.isBlank()) "application/octet-stream" else mime
                true
            } catch (e: Exception) {
                abort()
                false
            }
        }

        @Synchronized
        fun chunk(base64Data: String): Boolean {
            val stream = out ?: return false
            return try {
                stream.write(Base64.decode(base64Data, Base64.DEFAULT))
                true
            } catch (e: Exception) {
                false
            }
        }

        /** 受け取りを終え、一時ファイルを返す。空なら null */
        @Synchronized
        fun finish(): java.io.File? {
            try { out?.flush() } catch (e: Exception) { /* 下の長さ確認で弾く */ }
            try { out?.close() } catch (e: Exception) { /* 同上 */ }
            out = null
            val f = file
            file = null
            if (f == null || !f.exists() || f.length() == 0L) {
                f?.delete()
                return null
            }
            return f
        }

        @Synchronized
        fun abort() {
            try { out?.close() } catch (e: Exception) { /* 無視 */ }
            out = null
            file?.delete()
            file = null
        }

        /** 従来の一括送信（saveFile/shareFile）用：バイト列を一時ファイルへ置く */
        fun adopt(bytes: ByteArray, name: String, mime: String): java.io.File? {
            if (!begin(name, mime)) return null
            return try {
                out?.write(bytes)
                finish()
            } catch (e: Exception) {
                abort()
                null
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidSave から呼ばれ、シート画像・PDF・
     * バックアップを ACTION_CREATE_DOCUMENT（SAF）でユーザーが選んだ
     * 保存先へ書き込むブリッジ。WebView には DownloadListener が無いため、
     * 保存はこの経路で行う。
     *
     * データは分割送信（saveFileBegin/Chunk/End）で一時ファイルへ受け、
     * 保存先選択中も一時ファイルの場所を SharedPreferences に残す。
     * 選択中に画面が作り直されたりプロセスが再起動しても、結果を受け取る
     * 新しい Activity が同じ一時ファイルから書き込める。
     * 結果は Toast で知らせ、失敗時は理由も添える。あわせて
     * window.onSaveResult(true/false) が JS 側に定義されていれば呼ぶ。
     */
    class SaveBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // VoiceBridge の REQUEST_RECORD_AUDIO(1001) と衝突しない値
            const val REQUEST_CREATE_DOCUMENT = 1002
            private const val PREFS = "save_bridge_pending"
            private const val KEY_PATH = "path"
            private const val KEY_NAME = "name"
            private const val KEY_MIME = "mime"
        }

        private val receiver = ChunkedFileReceiver(context, "save")

        @JavascriptInterface
        fun saveFileBegin(fileName: String, mimeType: String): Boolean =
            receiver.begin(fileName, mimeType)

        @JavascriptInterface
        fun saveFileChunk(base64Data: String): Boolean = receiver.chunk(base64Data)

        @JavascriptInterface
        fun saveFileEnd(): Boolean {
            val file = receiver.finish() ?: return false
            launchPicker(file, receiver.fileName, receiver.mimeType)
            return true
        }

        @JavascriptInterface
        fun saveFileAbort() {
            receiver.abort()
        }

        /** 従来の一括送信（旧JSとの互換用） */
        @JavascriptInterface
        fun saveFile(base64Data: String, fileName: String, mimeType: String) {
            val bytes = try {
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                notifyResult(false, true, "データの受け渡しに失敗しました", fileName)
                return
            }
            val file = receiver.adopt(bytes, fileName, mimeType)
            if (file == null) {
                notifyResult(false, true, "保存の準備に失敗しました（一時ファイルを作れませんでした）", fileName)
                return
            }
            launchPicker(file, receiver.fileName, receiver.mimeType)
        }

        private fun launchPicker(file: java.io.File, fileName: String, mimeType: String) {
            val activity = context as? Activity
            if (activity == null) {
                file.delete()
                return
            }
            // 保存先選択中に作り直されても続けられるよう、先に控えておく
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_PATH, file.absolutePath)
                .putString(KEY_NAME, fileName)
                .putString(KEY_MIME, mimeType)
                .apply()
            // startActivityForResult はメインスレッドから呼ぶ
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, fileName)
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
                } catch (e: Exception) {
                    clearPending(file)
                    notifyResult(false, true, "保存先を選ぶ画面を開けませんでした（" + describe(e) + "）", fileName)
                }
            }
        }

        /** ACTION_CREATE_DOCUMENT の結果を受け取り、選択された Uri へ書き込む */
        fun handleCreateDocumentResult(resultCode: Int, data: Intent?) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val path = prefs.getString(KEY_PATH, null)
            val fileName = prefs.getString(KEY_NAME, "") ?: ""
            val file = if (path != null) java.io.File(path) else null
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK) {
                // ユーザーが保存先の選択をキャンセルした場合は Toast を出さない
                clearPending(file)
                notifyResult(false, false, null, fileName)
                return
            }
            if (uri == null) {
                clearPending(file)
                notifyResult(false, true, "保存先が返されませんでした。もう一度お試しください", fileName)
                return
            }
            if (file == null || !file.exists() || file.length() == 0L) {
                clearPending(file)
                notifyResult(false, true, "保存するデータが見つかりませんでした。もう一度お試しください", fileName)
                return
            }
            // 書き込みはバックグラウンドスレッドで行う
            Thread {
                var error: String? = null
                try {
                    val copied = writeToUri(uri, file)
                    if (copied != file.length()) {
                        error = "保存先へ最後まで書き込めませんでした（" + copied + "/" + file.length() + "バイト）"
                    }
                } catch (e: Exception) {
                    error = "保存先に書き込めませんでした（" + describe(e) + "）。別の保存先でお試しください"
                }
                clearPending(file)
                notifyResult(error == null, true, error, fileName)
            }.start()
        }

        /**
         * 保存先へ書き込む。プロバイダによっては切り詰め指定 "wt" が
         * 要る／受け付けない場合があるため、順に試して最後の失敗を投げる。
         */
        private fun writeToUri(uri: Uri, file: java.io.File): Long {
            var lastError: Exception? = null
            for (mode in arrayOf("wt", "w")) {
                try {
                    val out = context.contentResolver.openOutputStream(uri, mode)
                        ?: throw java.io.IOException("保存先を開けませんでした")
                    out.use { o ->
                        file.inputStream().use { input -> return input.copyTo(o) }
                    }
                } catch (e: Exception) {
                    lastError = e
                }
            }
            try {
                val out = context.contentResolver.openOutputStream(uri)
                    ?: throw java.io.IOException("保存先を開けませんでした")
                out.use { o ->
                    file.inputStream().use { input -> return input.copyTo(o) }
                }
            } catch (e: Exception) {
                lastError = e
            }
            throw lastError ?: java.io.IOException("保存先を開けませんでした")
        }

        private fun clearPending(file: java.io.File?) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
            file?.delete()
        }

        private fun describe(e: Exception): String {
            val msg = e.message?.take(80)
            return if (msg.isNullOrBlank()) e.javaClass.simpleName
            else e.javaClass.simpleName + ": " + msg
        }

        private fun notifyResult(ok: Boolean, showToast: Boolean, reason: String?, fileName: String) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (showToast) {
                    val msg = if (ok) {
                        if (fileName.isNotEmpty()) "保存しました：$fileName" else "保存しました"
                    } else if (!reason.isNullOrBlank()) {
                        "保存に失敗しました（$reason）"
                    } else {
                        "保存に失敗しました"
                    }
                    Toast.makeText(context, msg, if (ok) Toast.LENGTH_SHORT else Toast.LENGTH_LONG).show()
                }
                val js = "window.onSaveResult && window.onSaveResult(" + ok + ")"
                webView.evaluateJavascript(js, null)
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidBackup.pickBackup() から呼ばれ、
     * バックアップファイル（JSON）をドキュメントUIから選んでテキストとして読み、
     * window.onBackupFile(text) / window.onBackupError(code) で返すブリッジ。
     * 書き出しは SaveBridge（ACTION_CREATE_DOCUMENT）で共通化されている。
     */
    class BackupBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存、1003/1004=OCR と衝突しない値
            const val REQUEST_PICK_BACKUP = 1005
            const val ERROR_CANCELLED = 1
            const val ERROR_OPEN_FAILED = 2
        }

        /** バックアップファイルをドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pickBackup() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_PICK_BACKUP)
                } catch (e: Exception) {
                    notifyError(ERROR_OPEN_FAILED)
                }
            }
        }

        /** ファイル選択の結果を受け取り、内容をテキストとして JS へ返す */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                notifyError(ERROR_CANCELLED)
                return
            }
            // 読み込みはバックグラウンドスレッドで行う
            Thread {
                var text: String? = null
                try {
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        val bytes = input.readBytes()
                        // バックアップは小さい想定。異常に大きいファイルは弾く
                        if (bytes.size <= 32 * 1024 * 1024) {
                            text = String(bytes, Charsets.UTF_8)
                        }
                    }
                } catch (e: Exception) {
                    text = null
                }
                val t = text
                if (t != null) notifyFile(t) else notifyError(ERROR_OPEN_FAILED)
            }.start()
        }

        private fun notifyFile(text: String) {
            val js = "window.onBackupFile && window.onBackupFile(" +
                JSONObject.quote(text) + ")"
            evalJs(context, webView, js)
        }

        private fun notifyError(code: Int) {
            val js = "window.onBackupError && window.onBackupError(" + code + ")"
            evalJs(context, webView, js)
        }
    }

    /**
     * JavaScript 側の window.AndroidBg.pickImage() から呼ばれ、写真を1枚選ばせて、
     * 背景用に縮小した JPEG を data URL として window.__bgPicked へ返します。
     * 選んだ写真は端末の外へ出ません（WebView の localStorage に保存されるだけ）。
     */
    class BgBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存、1003/1004=OCR、1005=バックアップと衝突しない値
            const val REQUEST_PICK_BG = 1006
        }

        /** 背景用の写真をドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pickImage() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_PICK_BG)
                } catch (e: Exception) {
                    // 選べなかった場合は何もしない（背景は現状のまま）
                }
            }
        }

        /** 写真選択の結果を受け取り、縮小して JS へ返す */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                // キャンセルも知らせる（JS側の処理中表示を終わらせるため）
                evalJs(context, webView, "window.__bgPicked && window.__bgPicked(\"\")")
                return
            }
            Thread {
                var dataUrl: String? = null
                try {
                    // デコード時の縮小と EXIF の向き反映は共通処理に寄せる
                    val bitmap = decodeImageDownscaled(context.contentResolver, uri, 1280)
                    if (bitmap != null) {
                        val baos = ByteArrayOutputStream()
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                        dataUrl = "data:image/jpeg;base64," +
                            Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    }
                } catch (e: Exception) {
                    dataUrl = null
                }
                val url = dataUrl
                // 失敗時も空文字で知らせて処理中表示を終わらせる
                val js = "window.__bgPicked && window.__bgPicked(" +
                    JSONObject.quote(url ?: "") + ")"
                evalJs(context, webView, js)
            }.start()
        }
    }

    /**
     * JavaScript 側の window.AndroidScreen.setKeepScreenOn(true/false) から呼ばれ、
     * Activity の FLAG_KEEP_SCREEN_ON を切り替える（試合中のスリープ防止）。
     */
    class ScreenBridge(private val context: Context) {
        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (on) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidUpdate.openStorePage() から呼ばれ、
     * Google Play の自アプリページを開くブリッジ（更新のお知らせバナー用）。
     */
    class UpdateBridge(private val context: Context) {
        @JavascriptInterface
        fun openStorePage() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val uri = android.net.Uri.parse(
                    "https://play.google.com/store/apps/details?id=" + activity.packageName
                )
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (e: Exception) {
                    // Play ストア／ブラウザが無い環境では何もしない
                }
            }
        }

        /**
         * JavaScript 側の window.AndroidUpdate.openUrl(url) から呼ばれ、
         * https のリンクをブラウザで開くブリッジ（設定タブのヘルプ等）。
         * https 以外は開かない。
         */
        @JavascriptInterface
        fun openUrl(url: String) {
            val activity = context as? Activity ?: return
            if (!url.startsWith("https://")) return
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)))
                } catch (e: Exception) {
                    // ブラウザが無い環境では何もしない
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidShare から呼ばれ、受け取ったファイルを
     * キャッシュ領域に置いて FileProvider 経由で ACTION_SEND の共有シートを
     * 開くブリッジ（LINE などへ直接送るため）。
     * データは分割送信（shareFileBegin/Chunk/End）で一時ファイルへ受け、
     * 共有用ファイルは cacheDir/share/<時刻>/ に置く（同名の古い共有
     * ファイルを共有先が掴んだままにならないよう、毎回別の場所にする）。
     * 外部へは共有先アプリにだけ一時的な読み取り権限を渡す。
     * 失敗したら理由つきで Toast を出す（黙って終わらない）。
     */
    class ShareBridge(private val context: Context) {
        private val receiver = ChunkedFileReceiver(context, "share-incoming")

        @JavascriptInterface
        fun shareFileBegin(fileName: String, mimeType: String): Boolean =
            receiver.begin(fileName, mimeType)

        @JavascriptInterface
        fun shareFileChunk(base64Data: String): Boolean = receiver.chunk(base64Data)

        @JavascriptInterface
        fun shareFileEnd(): Boolean {
            val file = receiver.finish() ?: return false
            share(file, receiver.fileName, receiver.mimeType)
            return true
        }

        @JavascriptInterface
        fun shareFileAbort() {
            receiver.abort()
        }

        /** 従来の一括送信（旧JSとの互換用） */
        @JavascriptInterface
        fun shareFile(base64Data: String, fileName: String, mimeType: String) {
            val bytes = try {
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                toast("共有の準備に失敗しました（データの受け渡しに失敗しました）")
                return
            }
            val file = receiver.adopt(bytes, fileName, mimeType)
            if (file == null) {
                toast("共有の準備に失敗しました（一時ファイルを作れませんでした）")
                return
            }
            share(file, receiver.fileName, receiver.mimeType)
        }

        private fun share(incoming: java.io.File, fileName: String, mimeType: String) {
            val activity = context as? Activity
            if (activity == null) {
                incoming.delete()
                return
            }
            // ファイル配置はバックグラウンドスレッドで行う
            Thread {
                try {
                    val dir = java.io.File(
                        java.io.File(context.cacheDir, "share"),
                        System.currentTimeMillis().toString()
                    )
                    if (!dir.exists()) dir.mkdirs()
                    val file = java.io.File(dir, receiver.safeName(fileName))
                    incoming.inputStream().use { input ->
                        file.outputStream().use { output -> input.copyTo(output) }
                    }
                    incoming.delete()
                    if (!file.exists() || file.length() == 0L) {
                        throw java.io.IOException("共有ファイルを作れませんでした")
                    }
                    val uri = FileProvider.getUriForFile(
                        context, context.packageName + ".fileprovider", file
                    )
                    activity.runOnUiThread {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            // 一部の共有先は ClipData 経由でしか権限を受け取れない
                            clipData = android.content.ClipData.newUri(
                                context.contentResolver, fileName, uri
                            )
                        }
                        try {
                            activity.startActivity(Intent.createChooser(intent, "共有"))
                        } catch (e: Exception) {
                            Toast.makeText(
                                context,
                                "共有できるアプリが見つかりませんでした（" + e.javaClass.simpleName + "）",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                    }
                } catch (e: Exception) {
                    incoming.delete()
                    val msg = e.message?.take(80)
                    toast(
                        "共有の準備に失敗しました（" + e.javaClass.simpleName +
                            (if (msg.isNullOrBlank()) "" else ": " + msg) + "）"
                    )
                }
            }.start()
        }

        private fun toast(msg: String) {
            (context as? Activity)?.runOnUiThread {
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidOcr.capture() / pick() から呼ばれ、
     * メンバー表（紙）を撮影または写真から選んで、ML Kit の日本語テキスト認識
     * （モデル同梱版）で読み取り、行ごとのテキストと bounding box を
     * window.onOcrResult(json) / window.onOcrError(code) で返すブリッジ。
     * 認識は端末内で完結し、画像やテキストを外部へ送信しない。
     *
     * 流れは2段階に分かれる：
     * 1. 撮影／選択が終わると、画像をデコード時に縮小して読み込み（大きな
     *    カメラ写真をフル解像度でデコードするとメモリ不足で落ちるため）、
     *    プレビューを window.onOcrImageReady(json) で JS へ渡す。JS 側は
     *    範囲選択画面（写真の上でメンバー表の範囲を枠で選ぶ）を出す。
     * 2. JS から recognizeFull()（全体）または recognizeRegion(...)（範囲）
     *    が呼ばれたら、その画像／切り出し範囲だけを OCR にかける。
     *    キャンセル時は cancelImage() で保持中の画像を破棄する。
     *
     * 撮影は MediaStore に作った空エントリの Uri を EXTRA_OUTPUT に渡す方式で、
     * FileProvider も CAMERA 権限も不要（撮影はカメラアプリへ委譲する）。
     */
    class OcrBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存（SAF）と衝突しない値
            const val REQUEST_OCR_CAPTURE = 1003
            const val REQUEST_OCR_PICK = 1004
            const val ERROR_CANCELLED = 1
            const val ERROR_OPEN_FAILED = 2
            const val ERROR_RECOGNITION_FAILED = 3
            const val ERROR_NO_APP = 4
            // OCR 用に読み込む画像の長い辺の上限（px）。文字が読める解像度を
            // 保ちつつ、メモリ不足で落ちない大きさに収める
            const val OCR_MAX_SIDE = 3000
            // OCR 前処理で拡大する目安の幅（px）。これより狭い画像は
            // 文字が小さくて読みにくいので、長辺 OCR_MAX_SIDE を上限に拡大する
            const val OCR_MIN_WIDTH = 1500
            // 前処理後の画像の画素数の上限。長辺だけでは正方形に近い
            // 画像でメモリを使いすぎるため、面積でも頭打ちにする
            const val OCR_MAX_PIXELS = 8_000_000L
            // 範囲選択画面のプレビュー画像の長い辺の上限（px）
            const val PREVIEW_MAX_SIDE = 1200
            // これより小さい範囲指定は全体の読み取りとして扱う（割合）
            const val MIN_REGION_RATIO = 0.05
        }

        private var pendingCaptureUri: Uri? = null

        // 範囲選択待ちの画像（デコード・縮小・向き反映済み）と、その
        // 受け渡しを守るロック。認識に渡した時点で所有権が移り、
        // 認識側が解放まで責任を持つ
        private val imageLock = Object()
        private var pendingBitmap: Bitmap? = null

        /** カメラアプリを起動してメンバー表を撮影する */
        @JavascriptInterface
        fun capture() {
            val activity = context as? Activity ?: return
            // startActivityForResult と MediaStore への登録はメインスレッドで行う
            activity.runOnUiThread {
                val uri = createCaptureUri()
                if (uri == null) {
                    notifyError(ERROR_OPEN_FAILED)
                    return@runOnUiThread
                }
                pendingCaptureUri = uri
                val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    putExtra(MediaStore.EXTRA_OUTPUT, uri)
                    addFlags(
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_OCR_CAPTURE)
                } catch (e: Exception) {
                    deletePendingCapture()
                    notifyError(ERROR_NO_APP)
                }
            }
        }

        /** 写真（画像ファイル）をドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pick() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_OCR_PICK)
                } catch (e: Exception) {
                    notifyError(ERROR_NO_APP)
                }
            }
        }

        /** 範囲選択画面で「写真全体で読み取る」が選ばれたとき */
        @JavascriptInterface
        fun recognizeFull() {
            val bitmap = takePendingBitmap()
            if (bitmap == null) {
                notifyError(ERROR_OPEN_FAILED)
                return
            }
            startRecognition(bitmap, null)
        }

        /**
         * 範囲選択画面で「この範囲で読み取る」が選ばれたとき。
         * 座標は画像に対する割合（0〜1）で受け取り、その範囲だけを
         * 切り出して OCR にかける。切り出し元の全体画像は認識後に解放する。
         */
        @JavascriptInterface
        fun recognizeRegion(left: Double, top: Double, right: Double, bottom: Double) {
            val master = takePendingBitmap()
            if (master == null) {
                notifyError(ERROR_OPEN_FAILED)
                return
            }
            val l = left.coerceIn(0.0, 1.0)
            val t = top.coerceIn(0.0, 1.0)
            val r = right.coerceIn(0.0, 1.0)
            val b = bottom.coerceIn(0.0, 1.0)
            // 範囲が小さすぎる場合は全体の読み取りとして扱う
            if (r - l < MIN_REGION_RATIO || b - t < MIN_REGION_RATIO) {
                startRecognition(master, null)
                return
            }
            val x = (master.width * l).toInt().coerceIn(0, master.width - 1)
            val y = (master.height * t).toInt().coerceIn(0, master.height - 1)
            val w = (master.width * (r - l)).toInt().coerceIn(1, master.width - x)
            val h = (master.height * (b - t)).toInt().coerceIn(1, master.height - y)
            val cropped = try {
                Bitmap.createBitmap(master, x, y, w, h)
            } catch (e: Throwable) {
                null
            }
            if (cropped == null || cropped === master) {
                startRecognition(master, null)
            } else {
                startRecognition(cropped, master)
            }
        }

        /** 範囲選択画面でキャンセルされたとき：保持中の画像を破棄する */
        @JavascriptInterface
        fun cancelImage() {
            discardPendingBitmap()
        }

        /** 撮影結果を受け取り、撮影された画像を範囲選択へ進める */
        fun handleCaptureResult(resultCode: Int) {
            val uri = pendingCaptureUri
            pendingCaptureUri = null
            if (resultCode != Activity.RESULT_OK || uri == null) {
                // 空エントリが端末に残らないよう掃除してからキャンセルを伝える
                if (uri != null) {
                    try {
                        context.contentResolver.delete(uri, null, null)
                    } catch (e: Exception) {
                        // 掃除に失敗しても無視する
                    }
                }
                notifyError(ERROR_CANCELLED)
                return
            }
            prepareImage(uri)
        }

        /** 写真選択の結果を受け取り、選ばれた画像を範囲選択へ進める */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                notifyError(ERROR_CANCELLED)
                return
            }
            prepareImage(uri)
        }

        /** 撮影先として MediaStore に空の画像エントリを作る */
        private fun createCaptureUri(): Uri? {
            val values = ContentValues().apply {
                put(
                    MediaStore.Images.Media.DISPLAY_NAME,
                    "member_" + System.currentTimeMillis() + ".jpg"
                )
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                if (Build.VERSION.SDK_INT >= 29) {
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/BasketballScoresheet"
                    )
                }
            }
            return try {
                context.contentResolver.insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values
                )
            } catch (e: Exception) {
                null
            }
        }

        private fun deletePendingCapture() {
            val uri = pendingCaptureUri
            pendingCaptureUri = null
            if (uri != null) {
                try {
                    context.contentResolver.delete(uri, null, null)
                } catch (e: Exception) {
                    // 掃除に失敗しても無視する
                }
            }
        }

        /**
         * 撮影／選択された画像を読み込み、範囲選択画面用のプレビューを JS へ渡す。
         * 画像はデコード時に縮小して読み込む（フル解像度のままデコードすると、
         * 大きなカメラ写真ではメモリ不足でアプリが落ちてしまうため）。
         * 読み込みはバックグラウンドスレッドで行う。
         */
        private fun prepareImage(uri: Uri) {
            Thread {
                val bitmap = decodeImageDownscaled(
                    context.contentResolver, uri, OCR_MAX_SIDE
                )
                if (bitmap == null) {
                    notifyError(ERROR_OPEN_FAILED)
                    return@Thread
                }
                val preview = makePreviewDataUrl(bitmap)
                if (preview == null) {
                    // プレビューが作れなければ、範囲選択を挟まず全体を読み取る
                    startRecognition(bitmap, null)
                    return@Thread
                }
                setPendingBitmap(bitmap)
                notifyImageReady(preview, bitmap.width, bitmap.height)
            }.start()
        }

        /** 範囲選択待ちの画像を差し替える（前の画像は解放する） */
        private fun setPendingBitmap(bitmap: Bitmap) {
            synchronized(imageLock) {
                pendingBitmap?.let { recycleQuietly(it) }
                pendingBitmap = bitmap
            }
        }

        /** 保持中の画像の所有権を取り出す（取り出した側が解放まで責任を持つ） */
        private fun takePendingBitmap(): Bitmap? {
            synchronized(imageLock) {
                val bitmap = pendingBitmap
                pendingBitmap = null
                return bitmap
            }
        }

        private fun discardPendingBitmap() {
            takePendingBitmap()?.let { recycleQuietly(it) }
        }

        private fun recycleQuietly(bitmap: Bitmap) {
            try {
                if (!bitmap.isRecycled) bitmap.recycle()
            } catch (t: Throwable) {
                // 解放時の例外は無視する
            }
        }

        /** 範囲選択画面に表示するプレビュー（JPEG の data URL）を作る */
        private fun makePreviewDataUrl(bitmap: Bitmap): String? {
            var scaled: Bitmap? = null
            return try {
                val longest = maxOf(bitmap.width, bitmap.height)
                val previewBitmap = if (longest > PREVIEW_MAX_SIDE) {
                    val scale = PREVIEW_MAX_SIDE.toFloat() / longest
                    val created = Bitmap.createScaledBitmap(
                        bitmap,
                        (bitmap.width * scale).toInt().coerceAtLeast(1),
                        (bitmap.height * scale).toInt().coerceAtLeast(1),
                        true
                    )
                    scaled = created
                    created
                } else {
                    bitmap
                }
                val baos = ByteArrayOutputStream()
                previewBitmap.compress(Bitmap.CompressFormat.JPEG, 80, baos)
                "data:image/jpeg;base64," +
                    Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
            } catch (t: Throwable) {
                null
            } finally {
                val s = scaled
                if (s != null && s !== bitmap) recycleQuietly(s)
            }
        }

        /**
         * OCR 前処理：暗い写真・小さい文字でも読み取りやすくする。
         * 選手表を範囲選択しても文字が小さい場合や、暗い場所で斜めに
         * 撮った表では、そのままでは ML Kit がほとんど読めないことが
         * あるため、認識の直前に次を行う。
         * - 幅が 1500px 未満なら拡大する（最大2倍。ただし拡大後の長辺は
         *   3000px・画素数は OCR_MAX_PIXELS までとし、メモリを使いすぎない。
         *   元画像が上限を超える場合は上限に収まるよう縮小する）
         * - グレースケール化＋コントラスト強調（紙と文字の明暗差を広げる）
         * 失敗したら元の画像をそのまま返す（例外は外へ出さない）。
         * 返した画像が元と別物なら、呼び出し側で解放すること。
         */
        private fun preprocessForOcr(src: Bitmap): Bitmap {
            return try {
                val longSide = maxOf(src.width, src.height)
                var scale = if (src.width >= OCR_MIN_WIDTH) 1f else minOf(
                    2f,
                    OCR_MIN_WIDTH.toFloat() / src.width
                )
                // 長辺と画素数の上限に収める（拡大・縮小のどちらでも効かせる）
                scale = minOf(scale, OCR_MAX_SIDE.toFloat() / longSide)
                val pixels = src.width.toLong() * src.height.toLong()
                val pixelScale = kotlin.math.sqrt(
                    OCR_MAX_PIXELS.toDouble() / pixels.toDouble()
                ).toFloat()
                scale = minOf(scale, pixelScale)
                val w = (src.width * scale).toInt().coerceAtLeast(1)
                val h = (src.height * scale).toInt().coerceAtLeast(1)
                val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                val cm = ColorMatrix()
                cm.setSaturation(0f)
                val contrast = 1.4f
                val translate = (-0.5f * contrast + 0.5f) * 255f
                cm.postConcat(ColorMatrix(floatArrayOf(
                    contrast, 0f, 0f, 0f, translate,
                    0f, contrast, 0f, 0f, translate,
                    0f, 0f, contrast, 0f, translate,
                    0f, 0f, 0f, 1f, 0f
                )))
                val paint = Paint(Paint.FILTER_BITMAP_FLAG)
                paint.colorFilter = ColorMatrixColorFilter(cm)
                Canvas(out).drawBitmap(src, null, Rect(0, 0, w, h), paint)
                out
            } catch (t: Throwable) {
                src
            }
        }

        /**
         * ML Kit（日本語・モデル同梱版）で文字認識し、結果を JS へ返す。
         * target が認識対象、extra は認識後に一緒に解放する画像（範囲指定時の
         * 切り出し元の全体画像）。どちらの解放もこのメソッドが引き受ける。
         * 例外（OutOfMemoryError などの Error を含む）はすべてエラー通知に
         * 落とし、アプリは落とさない。
         *
         * 前処理した画像と元の画像（前処理なし）の両方で認識し、読み取れた
         * 行が多い方を採用する。前処理が原因で認識自体が失敗する端末・画像
         * でも、従来どおりの読み取りで拾えるようにするため。
         */
        private fun startRecognition(target: Bitmap, extra: Bitmap?) {
            val prepared = preprocessForOcr(target)
            if (prepared === target) {
                recognizeOnce(target) { ok, json, detail ->
                    finishRecognition(target, extra, prepared, if (ok) json else null, detail)
                }
                return
            }
            // 前処理あり／なしの両方で認識し、読み取れた行が多い方を採用する。
            // どちらか一方で認識自体が失敗しても、もう一方で拾えるようにする
            // （逐次実行なので、同時に保持する画像は増えない）。
            recognizeOnce(prepared) { preparedOk, preparedJson, preparedDetail ->
                recognizeOnce(target) { originalOk, originalJson, originalDetail ->
                    val best = when {
                        preparedOk && originalOk ->
                            if (lineCount(originalJson) > lineCount(preparedJson)) {
                                originalJson
                            } else {
                                preparedJson
                            }
                        preparedOk -> preparedJson
                        originalOk -> originalJson
                        else -> null
                    }
                    finishRecognition(target, extra, prepared, best, originalDetail ?: preparedDetail)
                }
            }
        }

        /** 認識結果JSONの行数（比較用。読めなければ0） */
        private fun lineCount(json: String?): Int {
            if (json == null) return 0
            return try {
                JSONObject(json).optJSONArray("lines")?.length() ?: 0
            } catch (t: Throwable) {
                0
            }
        }

        /**
         * 画像1枚を認識する。結果は (成功か, 行JSON) で1回だけ返す。
         * 画像の解放は呼び出し側の責任（ここでは解放しない）。
         */
        private fun recognizeOnce(
            bitmap: Bitmap,
            done: (Boolean, String?, String?) -> Unit
        ) {
            var recognizer: TextRecognizer? = null
            val finished = java.util.concurrent.atomic.AtomicBoolean(false)
            fun finish(ok: Boolean, json: String?, detail: String? = null) {
                if (!finished.compareAndSet(false, true)) return
                try {
                    recognizer?.close()
                } catch (e: Throwable) {
                    // クローズ時の例外は無視する
                }
                done(ok, json, detail)
            }
            try {
                val image = InputImage.fromBitmap(bitmap, 0)
                val r = TextRecognition.getClient(
                    JapaneseTextRecognizerOptions.Builder().build()
                )
                recognizer = r
                r.process(image)
                    .addOnSuccessListener { visionText ->
                        finish(true, buildLinesJson(visionText))
                    }
                    .addOnFailureListener { e -> finish(false, null, errorTag(e)) }
            } catch (t: Throwable) {
                finish(false, null, errorTag(t))
            }
        }

        /** 認識の後始末：画像を解放してから結果（またはエラー）を JS へ返す */
        /** 例外の種類を短い符号にする（エラー表示の切り分け用） */
        private fun errorTag(t: Throwable): String {
            val name = t.javaClass.simpleName
            val code = (t as? com.google.mlkit.common.MlKitException)?.errorCode
            return if (code != null) name + "/" + code else name
        }

        private fun finishRecognition(
            target: Bitmap,
            extra: Bitmap?,
            prepared: Bitmap,
            json: String?,
            detail: String? = null
        ) {
            if (prepared !== target) recycleQuietly(prepared)
            recycleQuietly(target)
            if (extra != null && extra !== target) recycleQuietly(extra)
            if (json != null) notifyResult(json)
            else notifyError(ERROR_RECOGNITION_FAILED, detail)
        }

        /** 認識結果を行単位（テキスト＋bounding box）の JSON にする */
        private fun buildLinesJson(visionText: Text): String {
            val lines = JSONArray()
            for (block in visionText.textBlocks) {
                for (line in block.lines) {
                    val box = line.boundingBox
                    val obj = JSONObject()
                    obj.put("text", line.text)
                    obj.put("left", box?.left ?: 0)
                    obj.put("top", box?.top ?: 0)
                    obj.put("right", box?.right ?: 0)
                    obj.put("bottom", box?.bottom ?: 0)
                    lines.put(obj)
                }
            }
            val root = JSONObject()
            root.put("lines", lines)
            return root.toString()
        }

        private fun notifyImageReady(previewDataUrl: String, width: Int, height: Int) {
            val root = JSONObject()
            root.put("preview", previewDataUrl)
            root.put("width", width)
            root.put("height", height)
            val js = "window.onOcrImageReady && window.onOcrImageReady(" +
                JSONObject.quote(root.toString()) + ")"
            evalJs(context, webView, js)
        }

        private fun notifyResult(json: String) {
            val js = "window.onOcrResult && window.onOcrResult(" +
                JSONObject.quote(json) + ")"
            evalJs(context, webView, js)
        }

        private fun notifyError(code: Int, detail: String? = null) {
            val arg = if (detail == null) "" else ", " + JSONObject.quote(detail)
            val js = "window.onOcrError && window.onOcrError(" + code + arg + ")"
            evalJs(context, webView, js)
        }
    }
}

/**
 * 各ブリッジから JS へ結果を返すための共通処理。
 * evaluateJavascript は UI スレッドで呼ぶ必要があるため、ここに集約する。
 */
private fun evalJs(context: Context, webView: WebView, js: String) {
    (context as? Activity)?.runOnUiThread {
        webView.evaluateJavascript(js, null)
    }
}

/**
 * 画像を「長い辺が maxSide 以下」になるよう、デコード時にサンプリングして
 * 読み込む共通処理（背景写真・メンバー表 OCR で共用）。
 * フル解像度のままデコードすると、大きなカメラ写真（数千万画素）では
 * OutOfMemoryError でアプリが落ちてしまうため、画像の読み込みは必ず
 * この経路を通す。EXIF の向きも反映する。失敗時は null を返し、
 * 例外（Error を含む）は外へ出さない。
 */
private fun decodeImageDownscaled(
    resolver: ContentResolver,
    uri: Uri,
    maxSide: Int
): Bitmap? {
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        while (longest / sample > maxSide) sample *= 2
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: return null
        applyExifOrientation(resolver, uri, decoded)
    } catch (t: Throwable) {
        // OutOfMemoryError などの Error も含めて握りつぶし、呼び出し側で
        // エラーメッセージ表示に落とす（アプリを落とさない）
        null
    }
}

/** EXIF の回転情報を Bitmap に反映する（回転が不要／失敗したときは元のまま） */
private fun applyExifOrientation(
    resolver: ContentResolver,
    uri: Uri,
    bitmap: Bitmap
): Bitmap {
    return try {
        var result = bitmap
        resolver.openInputStream(uri)?.use { input ->
            val exif = ExifInterface(input)
            val orientation = exif.getAttributeInt(
                ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL
            )
            val degrees = when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
            if (degrees != 0f) {
                val matrix = Matrix().apply { postRotate(degrees) }
                val rotated = Bitmap.createBitmap(
                    bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true
                )
                if (rotated !== bitmap) result = rotated
            }
        }
        result
    } catch (t: Throwable) {
        bitmap
    }
}
