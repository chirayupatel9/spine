package dev.chirayupatel.music.ui

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        splash.setKeepOnScreenCondition { vm.signedIn == null }
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        handle(intent)
        setContent {
            AlbumViewerTheme {
                LaunchedEffect(vm.wallMode) { applyWallMode(vm.wallMode) }
                LaunchedEffect(vm.wallMode, vm.keepAwake) { keepScreenOn(vm.wallMode || vm.keepAwake) }
                Crossfade(targetState = vm.signedIn, label = "root") { signedIn ->
                    when (signedIn) {
                        null -> Box(Modifier.fillMaxSize().background(Palette.Bg))
                        false -> SignInScreen(vm)
                        true -> ShelfScreen(vm)
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    /** A sign-in (or Spotify connection) coming back from the browser. */
    private fun handle(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == packageName && data.host == "auth") {
            vm.completeSignIn(data)
            setIntent(Intent(this, MainActivity::class.java))   // not again on rotation
        }
    }

    // Spotify's state is only asked for while the app is on screen.
    override fun onStart() { super.onStart(); vm.onForeground(true) }
    override fun onStop() { vm.onForeground(false); super.onStop() }
    // The microphone may have been allowed in Android's settings while the app was away.
    override fun onResume() { super.onResume(); vm.checkMicrophone() }

    /** Wall mode: no system bars (and the screen stays awake, below). */
    private fun applyWallMode(on: Boolean) {
        val c = WindowCompat.getInsetsController(window, window.decorView)
        if (on) {
            c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            c.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            c.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** Only while the app is on screen: Android lets the screen sleep again as soon as it isn't. */
    private fun keepScreenOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
}
