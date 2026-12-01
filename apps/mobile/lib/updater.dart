import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import 'push.dart';

/// Self-update for the installed app.
///
/// Releases are published from CI to the public `syncourse-downloads` repo,
/// together with a small `version.json` that names the version, the APK and its
/// checksum. The app reads that manifest, and on Android downloads the APK and
/// hands it to the system installer — the same "install over the top" flow a
/// store update uses, with the reader's data kept.
///
/// Nothing here interrupts: the check runs quietly at startup and the result is
/// a dismissible banner plus a row in Me → Settings. Desktop builds cannot
/// replace themselves, so they are pointed at the download page instead.
const _downloadsRepo = 'https://github.com/Hayredin950/syncourse-downloads';
const _latestBase = '$_downloadsRepo/releases/latest/download';
const _manifestUrl = '$_latestBase/version.json';
const _apiLatest =
    'https://api.github.com/repos/Hayredin950/syncourse-downloads/releases/latest';
const _releasesPage = '$_downloadsRepo/releases/latest';
const _dismissedKey = 'syncourse:updateDismissed';
const _autoUpdateKey = 'syncourse:autoUpdate';
const _autoNotifiedKey = 'syncourse:updateNotified';
const _autoOpenedKey = 'syncourse:updateInstallerOpened';

/// A sentence the reader can act on, instead of a raw exception. Download
/// failures surfaced things like
/// `ClientException: Connection closed while receiving data, uri=…`, which is
/// meaningless outside a debugger.
String friendlyUpdateError(Object error) {
  final text = '$error'.toLowerCase();
  if (text.contains('checksum')) {
    return 'The update file was incomplete. Check your connection and try again.';
  }
  if (text.contains('permission') || text.contains('installer')) {
    return 'The phone could not open the installer. Allow "Install unknown apps" for Syncourse in Android settings, then try again.';
  }
  if (text.contains('socket') ||
      text.contains('clientexception') ||
      text.contains('connection') ||
      text.contains('timed out') ||
      text.contains('timeout') ||
      text.contains('network') ||
      text.contains('handshake') ||
      text.contains('host') ||
      text.contains('broken pipe')) {
    return 'The download stopped because the connection dropped. Check your internet and try again.';
  }
  if (text.contains('no release information') ||
      text.contains('download failed')) {
    return 'The update server is not answering right now. Please try again in a few minutes.';
  }
  return 'Something went wrong while updating. Please try again.';
}

/// Older releases publish the git commit subject as their notes ("mobile:
/// 0.4.1 (14), stop publishing …"). Show a plain sentence for those instead of
/// developer shorthand.
String? readableNotes(AppRelease? release) {
  final notes = release?.notes?.trim();
  if (notes == null || notes.isEmpty) return null;
  const prefixes = [
    'cards:',
    'mobile:',
    'web:',
    'api:',
    'ci:',
    'fix:',
    'feat:',
    'chore:',
    'refactor:',
    'test:',
  ];
  final lower = notes.toLowerCase();
  final buildStamp = RegExp(r'\b\d+\.\d+\.\d+\s*\(\d+\)').hasMatch(notes);
  if (buildStamp || prefixes.any(lower.startsWith)) {
    return 'Bug fixes and improvements. Your library and sign-in stay exactly as they are.';
  }
  return notes;
}

class AppRelease {
  const AppRelease({
    required this.version,
    required this.build,
    required this.apkUrl,
    this.sha256,
    this.notes,
    this.tag,
  });

  final String version;
  final int build;
  final String apkUrl;
  final String? sha256;
  final String? notes;
  final String? tag;

  String get label => version.isEmpty ? tag ?? 'new version' : 'v$version';

  factory AppRelease.fromManifest(Map<String, dynamic> j) {
    final apk = (j['apk'] as String?)?.trim();
    return AppRelease(
      version: (j['version'] as String? ?? '').replaceFirst('v', ''),
      build: (j['build'] as num?)?.toInt() ?? 0,
      apkUrl: apk == null || apk.isEmpty
          ? '$_latestBase/syncourse-android.apk'
          : (apk.startsWith('http') ? apk : '$_latestBase/$apk'),
      sha256: j['sha256'] as String?,
      notes: j['notes'] as String?,
      tag: j['tag'] as String?,
    );
  }

  factory AppRelease.fromGitHub(Map<String, dynamic> j) {
    final assets = ((j['assets'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    Map<String, dynamic>? apk;
    for (final a in assets) {
      if (a['name'] == 'syncourse-android.apk') apk = a;
    }
    final tag = (j['tag_name'] as String? ?? '').trim();
    return AppRelease(
      version: tag.startsWith('v') ? tag.substring(1) : tag,
      build: 0,
      apkUrl: apk?['browser_download_url'] as String? ??
          '$_latestBase/syncourse-android.apk',
      notes: j['body'] as String?,
      tag: tag,
    );
  }
}

class AppUpdater extends ChangeNotifier {
  AppUpdater._();
  static final AppUpdater instance = AppUpdater._();

  AppRelease? _release;
  bool _checking = false;
  bool _checked = false;
  String? _error;
  String _currentVersion = '';
  int _currentBuild = 0;
  String? _dismissed;
  String? _notified;
  bool _autoUpdate = true;
  bool _downloading = false;
  double? _downloadProgress;
  String? _autoError;
  String? _autoVersion;

  AppRelease? get release => _release;
  bool get hasUpdate => _release != null;
  bool get checking => _checking;
  bool get checked => _checked;
  String? get error => _error;
  String get currentVersion => _currentVersion;
  String get currentLabel =>
      _currentVersion.isEmpty ? 'this build' : 'v$_currentVersion';
  bool get autoUpdate => _autoUpdate;
  bool get downloading => _downloading;
  double? get downloadProgress => _downloadProgress;
  String? get autoError => _autoError;

  /// The banner stays hidden for a version the reader already waved away.
  bool get dismissed => _release != null && _dismissed == _release!.version;

  Future<void> init() async {
    if (_currentVersion.isNotEmpty) return;
    try {
      final info = await PackageInfo.fromPlatform();
      _currentVersion = info.version;
      _currentBuild = int.tryParse(info.buildNumber) ?? 0;
      final prefs = await SharedPreferences.getInstance();
      _dismissed = prefs.getString(_dismissedKey);
      _notified = prefs.getString(_autoNotifiedKey);
      _autoUpdate = prefs.getBool(_autoUpdateKey) ?? true;
    } catch (_) {
      /* Version labels are cosmetic; the check still runs. */
    }
    notifyListeners();
    unawaited(check());
  }

  /// Turning this on applies to the update already on screen, not just the
  /// next one.
  Future<void> setAutoUpdate(bool value) async {
    if (_autoUpdate == value) return;
    _autoUpdate = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_autoUpdateKey, value);
    if (value && hasUpdate && Platform.isAndroid) {
      unawaited(_autoInstall());
    }
  }

  Future<void> dismiss() async {
    final r = _release;
    if (r == null) return;
    _dismissed = r.version;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_dismissedKey, r.version);
  }

  /// Ask the manifest (or, if it is missing, the GitHub API) for the newest
  /// build. A failure leaves the last result alone: a flaky network is not an
  /// "up to date" answer.
  Future<void> check({bool force = false}) async {
    if (_checking) return;
    if (_checked && !force) return;
    _checking = true;
    _error = null;
    notifyListeners();
    try {
      if (_currentVersion.isEmpty) {
        final info = await PackageInfo.fromPlatform();
        _currentVersion = info.version;
        _currentBuild = int.tryParse(info.buildNumber) ?? 0;
      }
      AppRelease? latest;
      try {
        final res = await http.get(Uri.parse(_manifestUrl), headers: const {
          'Accept': 'application/json'
        }).timeout(const Duration(seconds: 12));
        if (res.statusCode == 200 && res.body.trim().startsWith('{')) {
          latest = AppRelease.fromManifest(
              Map<String, dynamic>.from(jsonDecode(res.body) as Map));
        }
      } catch (_) {
        /* Fall through to the API. */
      }
      if (latest == null) {
        final res = await http.get(Uri.parse(_apiLatest), headers: const {
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'syncourse-app',
        }).timeout(const Duration(seconds: 12));
        if (res.statusCode == 200) {
          latest = AppRelease.fromGitHub(
              Map<String, dynamic>.from(jsonDecode(res.body) as Map));
        }
      }
      if (latest == null) throw StateError('No release information');
      _checked = true;
      _release = _isNewer(latest) ? latest : null;
      if (_release != null) unawaited(_afterReleaseFound(_release!));
    } catch (_) {
      _error =
          'Could not check for updates right now. Please try again in a few minutes.';
    } finally {
      _checking = false;
      notifyListeners();
    }
  }

  /// Announce a new build once, and (Android) start pulling it down without
  /// waiting for the reader to open the update sheet.
  Future<void> _afterReleaseFound(AppRelease release) async {
    if (_notified != release.version) {
      _notified = release.version;
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_autoNotifiedKey, release.version);
      await PushNotifications.instance.show(
        title: 'Update available · ${release.label}',
        body: Platform.isAndroid
            ? 'Tap to open Syncourse. It installs over this build and keeps your library.'
            : 'A newer build is published for your platform.',
        payload: '/me',
      );
    }
    if (_autoUpdate && Platform.isAndroid) {
      await _autoInstall();
    }
  }

  /// Download in the background, then open the system installer once per
  /// version. Android always shows its own final confirm sheet — an app cannot
  /// silently replace itself unless the device is managed or rooted.
  Future<void> _autoInstall() async {
    final release = _release;
    if (release == null || _downloading) return;
    if (_autoVersion == release.version &&
        _autoError == null &&
        _downloadProgress == 1) {
      return;
    }
    _autoVersion = release.version;
    _downloading = true;
    _downloadProgress = 0;
    _autoError = null;
    notifyListeners();
    try {
      final apk = await download(release, onProgress: (p) {
        _downloadProgress = p;
        notifyListeners();
      });
      _downloadProgress = 1;
      notifyListeners();
      final prefs = await SharedPreferences.getInstance();
      final opened = prefs.getString(_autoOpenedKey);
      await PushNotifications.instance.show(
        title: 'Update ready · ${release.label}',
        body:
            'Tap to finish installing. Your library and sign-in stay as they are.',
        payload: '/me',
      );
      if (opened != release.version) {
        await prefs.setString(_autoOpenedKey, release.version);
        await install(apk);
      }
    } catch (e) {
      _autoError = friendlyUpdateError(e);
      await PushNotifications.instance.show(
        title: 'Could not install ${release.label}',
        body: 'Open Me → Settings → App update to try again.',
        payload: '/me',
      );
    } finally {
      _downloading = false;
      notifyListeners();
    }
  }

  bool _isNewer(AppRelease latest) {
    if (latest.version.isEmpty) return false;
    final next = _parse(latest.version);
    final now = _parse(_currentVersion);
    for (var i = 0; i < 3; i++) {
      final a = i < next.length ? next[i] : 0;
      final b = i < now.length ? now[i] : 0;
      if (a != b) return a > b;
    }
    if (latest.build > 0 && _currentBuild > 0) {
      return latest.build > _currentBuild;
    }
    return false;
  }

  static List<int> _parse(String v) => v
      .split('.')
      .map((p) => int.tryParse(p.replaceAll(RegExp(r'[^0-9]'), '')) ?? 0)
      .toList();

  /// Download the APK into the cache, resuming from a previous complete file
  /// only when its checksum still matches. Progress is 0..1, or null when the
  /// server sends no length.
  Future<File> download(
    AppRelease release, {
    void Function(double? progress)? onProgress,
  }) async {
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/syncourse-${release.version}.apk');
    if (await file.exists() &&
        release.sha256 != null &&
        await _matchesSha(file, release.sha256!)) {
      onProgress?.call(1);
      return file;
    }
    if (await file.exists()) await file.delete();

    final client = http.Client();
    try {
      final res =
          await client.send(http.Request('GET', Uri.parse(release.apkUrl)));
      if (res.statusCode >= 400) {
        throw StateError('Download failed (${res.statusCode})');
      }
      final total = res.contentLength ?? 0;
      final sink = file.openWrite();
      var received = 0;
      await for (final chunk in res.stream) {
        received += chunk.length;
        sink.add(chunk);
        onProgress?.call(total > 0 ? received / total : null);
      }
      await sink.flush();
      await sink.close();
      if (release.sha256 != null && !await _matchesSha(file, release.sha256!)) {
        await file.delete();
        throw StateError('The download did not match its checksum');
      }
      onProgress?.call(1);
      return file;
    } finally {
      client.close();
    }
  }

  Future<bool> _matchesSha(File file, String expected) async {
    final digest = await sha256.bind(file.openRead()).first;
    return digest.toString().toLowerCase() == expected.trim().toLowerCase();
  }

  /// Hand the APK to the platform installer. Android shows its own confirm
  /// sheet ("Update app?") — the system does the install over the old build,
  /// keeping the reader signed in and their library untouched.
  Future<void> install(File apk) async {
    if (!Platform.isAndroid) {
      await openDownloadPage();
      return;
    }
    final result = await OpenFilex.open(
      apk.path,
      type: 'application/vnd.android.package-archive',
    );
    if (result.type != ResultType.done) {
      throw StateError(result.message.isEmpty
          ? 'The installer did not open'
          : result.message);
    }
  }

  Future<void> openDownloadPage() async {
    final uri = Uri.tryParse(_releasesPage);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }
}
