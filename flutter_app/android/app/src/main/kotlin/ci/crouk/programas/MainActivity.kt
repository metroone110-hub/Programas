package ci.crouk.programas

import android.content.pm.PackageManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

import android.os.Bundle
import com.google.android.gms.maps.MapsApiSettings

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MapsApiSettings.addInternalUsageAttributionId(this, "gmp_mcp_codeassist_v1_aistudio")
    }

    private val channelName = "ci.crouk.programas/nfc_hce"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "isHceSupported" -> {
                        val supported = packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)
                        result.success(supported)
                    }
                    "enableHce" -> {
                        val mat = call.argument<String>("matricule") ?: ""
                        ProgramasNfcHceService.setPassState(this, mat.isNotBlank(), mat)
                        result.success(true)
                    }
                    "disableHce" -> {
                        ProgramasNfcHceService.setPassState(this, false, "")
                        result.success(true)
                    }
                    "getHceStatus" -> {
                        val activeMat = ProgramasNfcHceService.getActiveMatricule(this)
                        result.success(mapOf("enabled" to (activeMat != null), "matricule" to (activeMat ?: "")))
                    }
                    else -> result.notImplemented()
                }
            }
    }
}
