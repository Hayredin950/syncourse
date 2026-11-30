import 'dart:io';

/// Post-`flutter create` fixes that the generated templates do not include.
///
/// Flutter puts `android.permission.INTERNET` in the debug and profile
/// manifests only. A release APK therefore has no network access at all, and
/// every request dies as `Failed host lookup` before it reaches the API. The
/// permission is inert in debug, so adding it to the main manifest is safe for
/// every build type.
///
/// The generated projects also name themselves `syncourse` everywhere, which is
/// what the launcher, window title and task switcher show. These patches only
/// touch user-visible labels; product/bundle names stay lowercase so the
/// packaging paths in the workflow keep working.
///
/// Run after `flutter create` and before `flutter build`:
///   dart tool/prepare_platforms.dart
void main() {
  _patchAndroidManifest();
  _patchAndroidGradle();
  _patchAndroidDeepLinks();
  _patchIosDeepLinks();
  _patchIosSpeechUsage();
  _patchMacosSpeechUsage();
  _patchWindowsTitle();
  _patchWindowsCoroutineShim();
  _patchLinuxTitles();
  _patchMacosDisplayName();
}

void _patchAndroidManifest() {
  const permission =
      '<uses-permission android:name="android.permission.INTERNET"/>';
  final manifest = File('android/app/src/main/AndroidManifest.xml');
  if (!manifest.existsSync()) {
    stdout.writeln('No Android manifest here — skipping Android.');
    return;
  }

  var xml = manifest.readAsStringSync();
  final before = xml;

  if (!xml.contains('android.permission.INTERNET')) {
    // The manifest is <manifest …> <application …> … </manifest>. Inserting the
    // permission as a sibling of <application> is the documented placement; a
    // permission inside <application> is ignored by the installer.
    xml = xml.replaceFirst(
      '<application',
      '$permission\n\n    <application',
    );
    stdout.writeln(xml == before
        ? 'Could not find <application> in the Android manifest.'
        : 'Added INTERNET permission to AndroidManifest.xml');
  }

  // Voice search (the mic beside the search box) needs the microphone, and
  // Android 11+ hides the recogniser unless the package declares it here.
  const micPermission =
      '<uses-permission android:name="android.permission.RECORD_AUDIO"/>';
  if (!xml.contains('android.permission.RECORD_AUDIO')) {
    xml = xml.replaceFirst(
      '<application',
      '$micPermission\n\n    <application',
    );
    stdout.writeln('Added RECORD_AUDIO permission to AndroidManifest.xml');
  }
  if (!xml.contains('android.speech.RecognitionService')) {
    const queries = '''    <queries>
        <intent>
            <action android:name="android.speech.RecognitionService" />
        </intent>
    </queries>

''';
    xml = xml.replaceFirst('<application', '$queries    <application');
    stdout.writeln('Declared the speech recogniser query on Android.');
  }

  // In-app updates hand the downloaded APK to the system installer. Android 8+
  // refuses that hand-off unless the app declares the install-packages
  // permission; the reader still confirms in the system sheet.
  const installPermission =
      '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>';
  if (!xml.contains('android.permission.REQUEST_INSTALL_PACKAGES')) {
    xml = xml.replaceFirst(
      '<application',
      '$installPermission\n\n    <application',
    );
    stdout.writeln('Added REQUEST_INSTALL_PACKAGES to AndroidManifest.xml');
  }

  // `flutter create --project-name syncourse` writes android:label="syncourse".
  // The launcher shows that string verbatim, so brand it.
  xml =
      xml.replaceAll('android:label="syncourse"', 'android:label="Syncourse"');

  if (xml != before) manifest.writeAsStringSync(xml);
}

/// `flutter_local_notifications` needs Java 8+ API desugaring even when the app
/// only shows immediate notifications. The generated Gradle file does not have
/// it, so every fresh `flutter create` would fail the Android build.
void _patchAndroidGradle() {
  for (final entry in [
    ('android/app/build.gradle.kts', 'kotlin'),
    ('android/app/build.gradle', 'groovy'),
  ]) {
    final file = File(entry.$1);
    if (!file.existsSync()) continue;
    var text = file.readAsStringSync();
    if (text.contains('isCoreLibraryDesugaringEnabled') ||
        text.contains('coreLibraryDesugaringEnabled')) {
      continue;
    }
    if (entry.$2 == 'kotlin') {
      text = text.replaceFirst(
        'compileOptions {',
        'compileOptions {\n        isCoreLibraryDesugaringEnabled = true',
      );
      text = '$text\n\ndependencies {\n'
          '    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")\n'
          '}\n';
    } else {
      text = text.replaceFirst(
        'compileOptions {',
        'compileOptions {\n        coreLibraryDesugaringEnabled true',
      );
      text = '$text\n\ndependencies {\n'
          "    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:2.1.4'\n"
          '}\n';
    }
    file.writeAsStringSync(text);
    stdout.writeln('Enabled Java desugaring in ${entry.$1}');
  }
}

/// Google's OAuth callback bounces through the API to `syncourse://auth`, so
/// both mobile platforms need that scheme registered or the sign-in silently
/// ends in the browser.
void _patchAndroidDeepLinks() {
  final manifest = File('android/app/src/main/AndroidManifest.xml');
  if (!manifest.existsSync()) return;
  var xml = manifest.readAsStringSync();
  if (xml.contains('android:scheme="syncourse"')) return;
  if (!xml.contains('</activity>')) return;
  const filter = '''
        <intent-filter>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="syncourse" android:host="auth" />
        </intent-filter>
''';
  xml = xml.replaceFirst('</activity>', '$filter    </activity>');
  manifest.writeAsStringSync(xml);
  stdout.writeln('Registered the syncourse:// deep link on Android.');
}

void _patchIosDeepLinks() {
  final plist = File('ios/Runner/Info.plist');
  if (!plist.existsSync()) return;
  final xml = plist.readAsStringSync();
  if (xml.contains('CFBundleURLTypes')) return;
  const entry = '''	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>syncourse</string>
			</array>
		</dict>
	</array>
''';
  final patched = xml.replaceFirst(
    RegExp(r'</dict>\s*</plist>'),
    '$entry</dict>\n</plist>',
  );
  if (patched == xml) return;
  plist.writeAsStringSync(patched);
  stdout.writeln('Registered the syncourse:// deep link on iOS.');
}

/// Voice search reads the microphone and, on Apple platforms, uses the system
/// speech recogniser. Both need a purpose string in Info.plist or the app is
/// terminated the moment the mic button is tapped.
void _patchIosSpeechUsage() {
  final plist = File('ios/Runner/Info.plist');
  if (!plist.existsSync()) return;
  var xml = plist.readAsStringSync();
  final before = xml;
  const entries = '''	<key>NSMicrophoneUsageDescription</key>
	<string>Syncourse uses the microphone only when you tap the mic to search by voice.</string>
	<key>NSSpeechRecognitionUsageDescription</key>
	<string>Syncourse turns your spoken search into text on your device.</string>
''';
  if (!xml.contains('NSMicrophoneUsageDescription')) {
    xml = xml.replaceFirst(
        RegExp(r'</dict>\s*</plist>'), '$entries</dict>\n</plist>');
  }
  if (xml != before) {
    plist.writeAsStringSync(xml);
    stdout.writeln('Added speech purpose strings to iOS Info.plist.');
  }
}

/// macOS additionally gates microphone access behind a hardened-runtime
/// entitlement, so the usage strings alone are not enough.
void _patchMacosSpeechUsage() {
  final plist = File('macos/Runner/Info.plist');
  if (plist.existsSync()) {
    var xml = plist.readAsStringSync();
    final before = xml;
    const entries = '''	<key>NSMicrophoneUsageDescription</key>
	<string>Syncourse uses the microphone only when you tap the mic to search by voice.</string>
	<key>NSSpeechRecognitionUsageDescription</key>
	<string>Syncourse turns your spoken search into text on your device.</string>
''';
    if (!xml.contains('NSMicrophoneUsageDescription')) {
      xml = xml.replaceFirst(
          RegExp(r'</dict>\s*</plist>'), '$entries</dict>\n</plist>');
    }
    if (xml != before) {
      plist.writeAsStringSync(xml);
      stdout.writeln('Added speech purpose strings to macOS Info.plist.');
    }
  }
  for (final name in ['DebugProfile.entitlements', 'Release.entitlements']) {
    final file = File('macos/Runner/$name');
    if (!file.existsSync()) continue;
    final xml = file.readAsStringSync();
    if (xml.contains('com.apple.security.device.audio-input')) continue;
    final patched = xml.replaceFirst(
      '</dict>',
      '\t<key>com.apple.security.device.audio-input</key>\n\t<true/>\n</dict>',
    );
    if (patched != xml) {
      file.writeAsStringSync(patched);
      stdout.writeln('Allowed microphone access in $name.');
    }
  }
}

void _patchWindowsTitle() {
  final main = File('windows/runner/main.cpp');
  if (!main.existsSync()) return;
  final code = main.readAsStringSync();
  // `window.Create(L"syncourse", origin, size)` is the title bar / taskbar text.
  final patched = code.replaceAll('L"syncourse"', 'L"Syncourse"');
  if (patched != code) {
    main.writeAsStringSync(patched);
    stdout.writeln('Renamed the Windows window title.');
  }
}

/// C++/WinRT still routes `co_await` through `<experimental/coroutine>`, which
/// MSVC 14.5x (Visual Studio 2026) turns into a hard error under `/await`
/// unless the deprecation is silenced. `flutter_local_notifications_windows`
/// pulls those headers, and without this define the whole Windows job fails —
/// which also blocks publishing the release for every other platform.
///
/// A directory-level definition is inherited by the plugin subdirectories that
/// Flutter adds later in this file, so the plugin itself stays untouched.
void _patchWindowsCoroutineShim() {
  final cmake = File('windows/CMakeLists.txt');
  if (!cmake.existsSync()) return;
  const define =
      'add_compile_definitions(_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS)';
  var text = cmake.readAsStringSync();
  if (text.contains('_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS')) {
    return;
  }
  final projectLine =
      RegExp(r'^project\(.*\)$', multiLine: true).firstMatch(text);
  if (projectLine != null) {
    final at = projectLine.end;
    text =
        '${text.substring(0, at)}\n\n# Silences MSVC 2026 /await deprecation in C++/WinRT.\n$define${text.substring(at)}';
  } else {
    text = '$define\n\n$text';
  }
  cmake.writeAsStringSync(text);
  stdout.writeln('Silenced the MSVC /await deprecation warning for Windows.');
}

void _patchLinuxTitles() {
  final app = File('linux/my_application.cc');
  if (!app.existsSync()) return;
  final code = app.readAsStringSync();
  final patched = code
      .replaceAll(
        'gtk_header_bar_set_title(header_bar, "syncourse")',
        'gtk_header_bar_set_title(header_bar, "Syncourse")',
      )
      .replaceAll(
        'gtk_window_set_title(window, "syncourse")',
        'gtk_window_set_title(window, "Syncourse")',
      );
  if (patched != code) {
    app.writeAsStringSync(patched);
    stdout.writeln('Renamed the Linux window titles.');
  }
}

void _patchMacosDisplayName() {
  final plist = File('macos/Runner/Info.plist');
  if (!plist.existsSync()) return;
  var xml = plist.readAsStringSync();
  if (xml.contains('CFBundleDisplayName')) return;
  // PRODUCT_NAME stays `syncourse` (the .app path the packaging step uses),
  // but the menu bar and Finder show the display name.
  final patched = xml.replaceFirst(
    '<key>CFBundleName</key>',
    '<key>CFBundleDisplayName</key>\n\t<string>Syncourse</string>\n\t<key>CFBundleName</key>',
  );
  if (patched != xml) {
    plist.writeAsStringSync(patched);
    stdout.writeln('Set the macOS display name.');
  }
}
