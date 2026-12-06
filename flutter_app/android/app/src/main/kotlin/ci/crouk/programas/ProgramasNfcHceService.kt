package ci.crouk.programas

import android.content.Context
import android.nfc.cardemulation.HostApduService
import android.os.Bundle
import java.nio.charset.StandardCharsets

class ProgramasNfcHceService : HostApduService() {
    companion object {
        private const val PREFS_NAME = "programas_hce_prefs"
        private const val KEY_ENABLED = "hce_enabled"
        private const val KEY_MATRICULE = "hce_matricule"

        private val STATUS_SUCCESS = byteArrayOf(0x90.toByte(), 0x00.toByte())
        private val STATUS_FAILED = byteArrayOf(0x6A.toByte(), 0x82.toByte())

        private val AID_SELECT = byteArrayOf(
            0x00.toByte(), 0xA4.toByte(), 0x04.toByte(), 0x00.toByte(),
            0x07.toByte(), 0xD2.toByte(), 0x76.toByte(), 0x00.toByte(),
            0x00.toByte(), 0x85.toByte(), 0x01.toByte(), 0x01.toByte()
        )
        private val CC_SELECT = byteArrayOf(
            0x00.toByte(), 0xA4.toByte(), 0x00.toByte(), 0x0C.toByte(),
            0x02.toByte(), 0xE1.toByte(), 0x03.toByte()
        )
        private val NDEF_SELECT = byteArrayOf(
            0x00.toByte(), 0xA4.toByte(), 0x00.toByte(), 0x0C.toByte(),
            0x02.toByte(), 0xE1.toByte(), 0x04.toByte()
        )

        // NFC Forum Type 4 Tag Capability Container (15 bytes)
        private val CC_FILE = byteArrayOf(
            0x00.toByte(), 0x0F.toByte(),
            0x20.toByte(),
            0x00.toByte(), 0xFF.toByte(),
            0x00.toByte(), 0xFF.toByte(),
            0x04.toByte(), 0x06.toByte(),
            0xE1.toByte(), 0x04.toByte(),
            0x04.toByte(), 0x00.toByte(),
            0x00.toByte(),
            0xFF.toByte()
        )

        fun setPassState(context: Context, enabled: Boolean, matricule: String) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ENABLED, enabled)
                .putString(KEY_MATRICULE, matricule.trim().uppercase())
                .apply()
        }

        fun getActiveMatricule(context: Context): String? {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean(KEY_ENABLED, false)) return null
            val mat = prefs.getString(KEY_MATRICULE, "")?.trim()?.uppercase() ?: ""
            return if (mat.isNotEmpty() && !mat.startsWith("FB-")) mat else null
        }
    }

    private var activeFile: ByteArray? = null

    private fun buildNdefFile(text: String): ByteArray {
        val textBytes = text.toByteArray(StandardCharsets.UTF_8)
        val langBytes = "fr".toByteArray(StandardCharsets.US_ASCII)
        val payloadLen = 1 + langBytes.size + textBytes.size
        val record = ByteArray(4 + payloadLen)
        record[0] = 0xD1.toByte() // MB=1, ME=1, SR=1, TNF=0x01 (Well-known)
        record[1] = 0x01.toByte() // Type length = 1
        record[2] = (payloadLen and 0xFF).toByte()
        record[3] = 0x54.toByte() // 'T' (Text record)
        record[4] = (langBytes.size and 0x3F).toByte()
        System.arraycopy(langBytes, 0, record, 5, langBytes.size)
        System.arraycopy(textBytes, 0, record, 5 + langBytes.size, textBytes.size)

        val nlen = record.size
        val full = ByteArray(2 + nlen)
        full[0] = ((nlen shr 8) and 0xFF).toByte()
        full[1] = (nlen and 0xFF).toByte()
        System.arraycopy(record, 0, full, 2, nlen)
        return full
    }

    private fun startsWithBytes(source: ByteArray, prefix: ByteArray): Boolean {
        if (source.size < prefix.size) return false
        for (i in prefix.indices) {
            if (source[i] != prefix[i]) return false
        }
        return true
    }

    override fun processCommandApdu(commandApdu: ByteArray?, extras: Bundle?): ByteArray {
        if (commandApdu == null || commandApdu.size < 4) return STATUS_FAILED
        val mat = getActiveMatricule(this) ?: return STATUS_FAILED

        if (startsWithBytes(commandApdu, AID_SELECT)) {
            activeFile = null
            return STATUS_SUCCESS
        }

        if (commandApdu.contentEquals(CC_SELECT)) {
            activeFile = CC_FILE
            return STATUS_SUCCESS
        }

        if (commandApdu.contentEquals(NDEF_SELECT)) {
            activeFile = buildNdefFile("MAT:$mat")
            return STATUS_SUCCESS
        }

        // READ BINARY: 00 B0 <P1> <P2> <Le>
        if (commandApdu.size >= 5 && commandApdu[0] == 0x00.toByte() && commandApdu[1] == 0xB0.toByte()) {
            val file = activeFile ?: return STATUS_FAILED
            val offset = ((commandApdu[2].toInt() and 0xFF) shl 8) or (commandApdu[3].toInt() and 0xFF)
            var le = commandApdu[4].toInt() and 0xFF
            if (le == 0) le = 256
            if (offset >= file.size) return STATUS_FAILED
            val len = minOf(le, file.size - offset)
            val response = ByteArray(len + 2)
            System.arraycopy(file, offset, response, 0, len)
            response[len] = STATUS_SUCCESS[0]
            response[len + 1] = STATUS_SUCCESS[1]
            return response
        }

        return STATUS_FAILED
    }

    override fun onDeactivated(reason: Int) {
        activeFile = null
    }
}
