import 'dart:convert';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

const int _pinIterations = 150000;

class _PowJob {
  final String challenge;
  final int difficulty;
  const _PowJob(this.challenge, this.difficulty);
}

class _Pbkdf2Job {
  final String pin;
  final String saltHex;
  final int iterations;
  const _Pbkdf2Job(this.pin, this.saltHex, this.iterations);
}

bool _hasLeadingZeroBits(List<int> bytes, int bits) {
  final fullBytes = bits ~/ 8;
  final remBits = bits % 8;
  for (var i = 0; i < fullBytes; i++) {
    if (bytes[i] != 0) return false;
  }
  if (remBits > 0) {
    final mask = (0xff << (8 - remBits)) & 0xff;
    if ((bytes[fullBytes] & mask) != 0) return false;
  }
  return true;
}

String? _solvePowIsolate(_PowJob job) {
  for (var nonce = 0; nonce < 250000; nonce++) {
    final nonceStr = nonce.toRadixString(36);
    final bytes = utf8.encode('${job.challenge}:$nonceStr');
    final digest = sha256.convert(bytes).bytes;
    if (_hasLeadingZeroBits(digest, job.difficulty)) {
      return nonceStr;
    }
  }
  return null;
}

Uint8List _hexToBytes(String hex) {
  final clean = hex.replaceAll(RegExp(r'[^0-9a-fA-F]'), '');
  final len = clean.length ~/ 2;
  final out = Uint8List(len);
  for (var i = 0; i < len; i++) {
    out[i] = int.parse(clean.substring(i * 2, i * 2 + 2), radix: 16);
  }
  return out;
}

String _bytesToHex(List<int> bytes) {
  final sb = StringBuffer();
  for (final b in bytes) {
    sb.write(b.toRadixString(16).padLeft(2, '0'));
  }
  return sb.toString();
}

/// PBKDF2-HMAC-SHA256 (32 octets / 256 bits) identique à WebCrypto dans PinLock.tsx
String _pbkdf2Isolate(_Pbkdf2Job job) {
  final passwordBytes = utf8.encode(job.pin);
  final saltBytes = _hexToBytes(job.saltHex);
  final hmac = Hmac(sha256, passwordBytes);

  // Block index 1 (since dkLen = 32 = SHA256 digest length)
  final blockInput = Uint8List(saltBytes.length + 4);
  blockInput.setRange(0, saltBytes.length, saltBytes);
  blockInput[saltBytes.length] = 0;
  blockInput[saltBytes.length + 1] = 0;
  blockInput[saltBytes.length + 2] = 0;
  blockInput[saltBytes.length + 3] = 1;

  var u = Uint8List.fromList(hmac.convert(blockInput).bytes);
  final t = Uint8List.fromList(u);

  for (var i = 1; i < job.iterations; i++) {
    u = Uint8List.fromList(hmac.convert(u).bytes);
    for (var j = 0; j < t.length; j++) {
      t[j] ^= u[j];
    }
  }
  return _bytesToHex(t);
}

class CryptoHelper {
  static Future<String?> solvePowChallenge(String challenge, int difficulty) {
    return compute(_solvePowIsolate, _PowJob(challenge, difficulty));
  }

  static Future<String> hashPin(String pin, String saltHex) {
    return compute(_pbkdf2Isolate, _Pbkdf2Job(pin, saltHex, _pinIterations));
  }

  static String generatePinSaltHex() {
    final rng = Random.secure();
    final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
    return _bytesToHex(bytes);
  }
}
