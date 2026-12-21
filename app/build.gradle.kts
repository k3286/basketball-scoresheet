plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "jp.k3286.basketballscoresheet"
    compileSdk = 36

    defaultConfig {
        applicationId = "jp.k3286.basketballscoresheet"
        minSdk = 26
        targetSdk = 36
        versionCode = 75
        versionName = "1.73"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // メンバー表のOCR取り込み：ML Kit 日本語テキスト認識（モデル同梱版）
    // 認識は端末内で完結し、画像やテキストを外部へ送信しない。
    implementation("com.google.mlkit:text-recognition-japanese:16.0.1")
    // 下部のバナー広告（Google AdMob）。試合情報・設定タブのみ表示
    implementation("com.google.android.gms:play-services-ads:25.5.0")
    // 広告を消す買い切り（Google Play Billing）
    implementation("com.android.billingclient:billing:8.3.0")
}
