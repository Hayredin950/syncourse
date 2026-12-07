import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../features.dart';
import '../models.dart';
import '../notifications.dart';
import '../theme.dart';
import '../updater.dart';
import 'certificates_screen.dart';
import '../widgets/ui.dart';
import '../widgets/update_notice.dart';

const _webApp = 'https://syncourse.pages.dev';

const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

String _date(String? iso) {
  if (iso == null || iso.isEmpty) return '—';
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  return '${d.day} ${_months[d.month - 1]} ${d.year}';
}

/// Grouped money, matching the web's `toLocaleString()`.
String _money(dynamic value) {
  final n = value is num ? value : num.tryParse('$value');
  if (n == null) return '$value';
  final whole =
      n == n.roundToDouble() ? n.toStringAsFixed(0) : n.toStringAsFixed(2);
  final parts = whole.split('.');
  final digits = parts[0];
  final buf = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) buf.write(',');
    buf.write(digits[i]);
  }
  return parts.length > 1 ? '${buf.toString()}.${parts[1]}' : buf.toString();
}

/// The Me surface, mirroring `apps/web/src/app/me/page.tsx`: the profile card,
/// the stat grid, then Library, Stats, Subscription and Settings tabs.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  String _tab = 'library';
  UserProfile? _profile;
  bool _loading = true;
  String? _error;
  bool _signedIn = false;

  Map<String, dynamic>? _stats;
  bool _statsLoading = false;
  bool _statsFailed = false;

  List<Map<String, dynamic>>? _certs;
  List<Map<String, dynamic>>? _receipts;
  Map<String, dynamic>? _perks;
  PlanStatus? _planStatus;
  String? _supportEmail;

  static const _planLabel = <String, String>{
    '1m': '1 Month',
    '3m': '3 Months',
    '6m': '6 Months',
  };

  PlanQuote? get _upgradeQuote {
    for (final q in _planStatus?.quotes ?? const <PlanQuote>[]) {
      if (q.upgrade) return q;
    }
    return null;
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    // Support contacts come from the server so the operator can change them
    // without shipping a new app build. Failure is silent: the support card
    // simply hides its action until the next load.
    try {
      final settings = await Api.supportSettings();
      final email = (settings['email'] as String?)?.trim();
      if (mounted && email != null && email.isNotEmpty) {
        setState(() => _supportEmail = email);
      }
    } catch (_) {
      // Keep whatever the previous load found.
    }
    final token = await Api.loadToken();
    _signedIn = token != null;
    if (!_signedIn) {
      if (mounted) setState(() => _loading = false);
      return;
    }
    try {
      final p = await Api.me();
      final planStatus = await Api.planStatus();
      if (!mounted) return;
      setState(() {
        _profile = p;
        _planStatus = planStatus;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = '$e';
        _loading = false;
      });
    }
  }

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  void _selectTab(String tab) {
    setState(() => _tab = tab);
    if (tab == 'stats') _loadStats();
    if (tab == 'subscription') _loadSubscription();
  }

  Future<void> _loadStats() async {
    if (_stats != null || _statsLoading) return;
    setState(() {
      _statsLoading = true;
      _statsFailed = false;
    });
    try {
      final data = await Api.stats();
      if (!mounted) return;
      setState(() {
        _stats = data;
        _statsLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _statsFailed = true;
        _statsLoading = false;
      });
    }
  }

  Future<void> _loadSubscription() async {
    if (_certs == null) {
      Api.myCertificates().then((rows) {
        if (mounted) setState(() => _certs = rows);
      }).catchError((_) {
        if (mounted) setState(() => _certs = const []);
      });
    }
    if (_receipts == null) {
      Api.receipts().then((rows) {
        if (mounted) setState(() => _receipts = rows);
      }).catchError((_) {
        if (mounted) setState(() => _receipts = const []);
      });
    }
    if (_perks == null) {
      Api.perks().then((data) {
        if (mounted) setState(() => _perks = data);
      }).catchError((_) {
        if (mounted) setState(() => _perks = null);
      });
    }
    Api.planStatus().then((data) {
      if (mounted && data != null) setState(() => _planStatus = data);
    }).catchError((_) {});
  }

  Future<void> _signIn() async {
    await Navigator.pushNamed(context, '/auth');
    if (mounted) _load();
  }

  Future<void> _signOut() async {
    await Api.logout();
    await NotificationsController.instance.refresh();
    if (!mounted) return;
    setState(() {
      _profile = null;
      _signedIn = false;
      _stats = null;
      _certs = null;
      _receipts = null;
      _perks = null;
      _tab = 'library';
    });
  }

  Future<void> _open(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok) _toast('Could not open $url');
  }

  Future<void> _share() async {
    final p = _profile;
    if (p == null) return;
    final url = '$_webApp/u/${p.username}';
    try {
      await SharePlus.instance.share(
        ShareParams(title: '${p.name} on Syncourse', uri: Uri.parse(url)),
      );
    } catch (_) {
      await Clipboard.setData(ClipboardData(text: url));
      _toast('Profile link copied');
    }
  }

  Future<void> _editProfile() async {
    final p = _profile;
    if (p == null) return;
    final name = TextEditingController(text: p.name);
    final username = TextEditingController(text: p.username);
    final avatar = TextEditingController(text: p.avatarUrl ?? '');
    var gender = p.gender ?? '';
    var year = p.yearOfStudy ?? 0;
    final department = TextEditingController(text: p.department ?? '');
    final university = TextEditingController(text: p.university ?? '');
    final picked = <String>{...p.interests};
    var cats = <CategoryRow>[];
    try {
      cats = await Api.categories();
    } catch (_) {
      /* Offline: the rest of the sheet still saves. */
    }
    var saving = false;
    var uploadingAvatar = false;
    if (!mounted) return;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (context) => StatefulBuilder(
        builder: (context, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
              20, 20, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Edit profile',
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              const Text('Your name and handle are what other members see.',
                  style: TextStyle(fontSize: 11.5, color: AppColors.dim)),
              const SizedBox(height: 16),
              const _FieldLabel('Display name'),
              TextField(
                controller: name,
                textInputAction: TextInputAction.next,
                onChanged: (_) => setSheet(() {}),
              ),
              const SizedBox(height: 12),
              const _FieldLabel('Username'),
              TextField(
                controller: username,
                onChanged: (_) => setSheet(() {}),
                inputFormatters: [
                  FilteringTextInputFormatter.allow(RegExp(r'[a-zA-Z0-9_@]')),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                'Your page: $_webApp/u/${username.text.replaceAll('@', '')}',
                style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
              ),
              const SizedBox(height: 12),
              const _FieldLabel('Profile image URL'),
              TextField(
                controller: avatar,
                keyboardType: TextInputType.url,
                decoration:
                    const InputDecoration(hintText: 'https://… (optional)'),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  CircleAvatar(
                    radius: 26,
                    backgroundColor: AppColors.surfaceRaised,
                    backgroundImage: avatar.text.trim().isNotEmpty
                        ? NetworkImage(avatar.text.trim())
                        : null,
                    child: avatar.text.trim().isEmpty
                        ? Text(
                            (name.text.trim().isEmpty
                                    ? '?'
                                    : name.text.trim()[0])
                                .toUpperCase(),
                            style: const TextStyle(
                                fontSize: 18, fontWeight: FontWeight.w800),
                          )
                        : null,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        OutlinedButton.icon(
                          onPressed: uploadingAvatar
                              ? null
                              : () async {
                                  final picker = ImagePicker();
                                  final file = await picker.pickImage(
                                    source: ImageSource.gallery,
                                    maxWidth: 512,
                                    maxHeight: 512,
                                    imageQuality: 85,
                                  );
                                  if (file == null) return;
                                  setSheet(() => uploadingAvatar = true);
                                  try {
                                    final bytes = await file.readAsBytes();
                                    final ext =
                                        file.name.split('.').last.toLowerCase();
                                    final mime = ext == 'png'
                                        ? 'image/png'
                                        : ext == 'webp'
                                            ? 'image/webp'
                                            : 'image/jpeg';
                                    final dataUrl =
                                        'data:$mime;base64,${base64Encode(bytes)}';
                                    final url = await Api.uploadImage(dataUrl);
                                    if (context.mounted) {
                                      avatar.text = url;
                                      setSheet(() {});
                                    }
                                  } catch (e) {
                                    if (context.mounted) {
                                      ScaffoldMessenger.of(context)
                                          .showSnackBar(
                                        SnackBar(content: Text('$e')),
                                      );
                                    }
                                  } finally {
                                    if (context.mounted) {
                                      setSheet(() => uploadingAvatar = false);
                                    }
                                  }
                                },
                          icon: const Icon(Icons.upload_file, size: 16),
                          label: Text(
                              uploadingAvatar ? 'Uploading…' : 'Upload image'),
                        ),
                        const SizedBox(height: 4),
                        const Text('JPEG, PNG, WebP or GIF, up to 5MB.',
                            style:
                                TextStyle(fontSize: 10, color: AppColors.dim)),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              const _FieldLabel('Gender'),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final g in const ['', 'Male', 'Female', 'Non-binary'])
                    ChoiceChip(
                      label: Text(g.isEmpty ? 'Prefer not to say' : g),
                      selected: gender == g,
                      onSelected: (_) => setSheet(() => gender = g),
                    ),
                ],
              ),
              const SizedBox(height: 18),
              const _FieldLabel('Study profile'),
              const Text('Used only for the “For your year” shelf.',
                  style: TextStyle(fontSize: 11, color: AppColors.dim)),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (var y = 0; y <= 7; y++)
                    ChoiceChip(
                      label: Text(y == 0 ? 'No year' : 'Year $y'),
                      selected: year == y,
                      onSelected: (_) => setSheet(() => year = y),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              const _FieldLabel('Department or programme'),
              TextField(
                controller: department,
                decoration: const InputDecoration(
                    hintText: 'e.g. Electrical engineering'),
              ),
              const SizedBox(height: 10),
              const _FieldLabel('University or college'),
              TextField(
                controller: university,
                decoration: const InputDecoration(
                    hintText: 'e.g. Addis Ababa University'),
              ),
              if (cats.isNotEmpty) ...[
                const SizedBox(height: 18),
                Row(
                  children: [
                    const Expanded(child: _FieldLabel('Interests')),
                    Text('${picked.length}/8 selected',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim)),
                  ],
                ),
                const Text(
                    'Up to eight topics. The home shelves and recommendations use them.',
                    style: TextStyle(fontSize: 11, color: AppColors.dim)),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final c in cats)
                      ChoiceChip(
                        label: Text(c.name),
                        selected: picked.contains(c.slug),
                        onSelected: (_) => setSheet(() {
                          if (picked.contains(c.slug)) {
                            picked.remove(c.slug);
                          } else if (picked.length < 8) {
                            picked.add(c.slug);
                          }
                        }),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 20),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: saving
                      ? null
                      : () async {
                          setSheet(() => saving = true);
                          try {
                            await Api.updateProfile({
                              'name': name.text.trim().isEmpty
                                  ? null
                                  : name.text.trim(),
                              'username': username.text
                                      .trim()
                                      .replaceFirst(RegExp(r'^@'), '')
                                      .isEmpty
                                  ? null
                                  : username.text
                                      .trim()
                                      .replaceFirst(RegExp(r'^@'), ''),
                              'avatarUrl': avatar.text.trim().isEmpty
                                  ? null
                                  : avatar.text.trim(),
                              'gender': gender.isEmpty ? null : gender,
                              'yearOfStudy': year,
                              'department': department.text.trim(),
                              'university': university.text.trim(),
                              'interests': picked.toList(),
                            });
                            if (context.mounted) {
                              Navigator.pop(context, true);
                            }
                          } catch (e) {
                            if (context.mounted) {
                              ScaffoldMessenger.of(context)
                                  .showSnackBar(SnackBar(content: Text('$e')));
                              setSheet(() => saving = false);
                            }
                          }
                        },
                  child: Text(saving ? 'Saving…' : 'Save profile'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    name.dispose();
    username.dispose();
    avatar.dispose();
    department.dispose();
    university.dispose();
    if (ok == true) {
      _toast('Profile updated');
      _load();
    }
  }

  Future<void> _changePassword() async {
    final p = _profile;
    if (p == null) return;
    final current = TextEditingController();
    final next = TextEditingController();
    var busy = false;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (context) => StatefulBuilder(
        builder: (context, setSheet) {
          return Padding(
            padding: EdgeInsets.fromLTRB(
                20, 20, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(p.hasPassword ? 'Change password' : 'Set a password',
                    style: const TextStyle(
                        fontSize: 20, fontWeight: FontWeight.w800)),
                const SizedBox(height: 4),
                Text(
                  p.hasPassword
                      ? 'You stay signed in on this device.'
                      : 'You signed in with Google. A password lets you in without it.',
                  style: const TextStyle(fontSize: 11.5, color: AppColors.dim),
                ),
                const SizedBox(height: 16),
                if (p.hasPassword) ...[
                  const _FieldLabel('Current password'),
                  TextField(
                    controller: current,
                    obscureText: true,
                    onChanged: (_) => setSheet(() {}),
                  ),
                  const SizedBox(height: 12),
                ],
                const _FieldLabel('New password'),
                TextField(
                  controller: next,
                  obscureText: true,
                  onChanged: (_) => setSheet(() {}),
                  decoration:
                      const InputDecoration(hintText: 'Min 8 characters'),
                ),
                const SizedBox(height: 20),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: busy ||
                            next.text.length < 8 ||
                            (p.hasPassword && current.text.isEmpty)
                        ? null
                        : () async {
                            setSheet(() => busy = true);
                            try {
                              await Api.changePassword(current.text, next.text);
                              if (context.mounted) {
                                Navigator.pop(context, true);
                              }
                            } catch (e) {
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(content: Text('$e')));
                                setSheet(() => busy = false);
                              }
                            }
                          },
                    child: Text(busy ? 'Saving…' : 'Save password'),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
    current.dispose();
    next.dispose();
    if (ok == true) {
      _toast('Password updated');
      _load();
    }
  }

  Future<void> _saveSettings(Map<String, dynamic> body) async {
    final previous = _profile;
    if (previous == null) return;
    // Flip the switch in place first. Reloading the whole page on every tap
    // replaced the sheet with a spinner, which read as "the toggle did nothing".
    setState(() {
      _profile = previous.copyWith(
        settings: body['settings'] is Map
            ? Map<String, dynamic>.from(body['settings'] as Map)
            : null,
        privacy: body['privacy'] is Map
            ? Map<String, dynamic>.from(body['privacy'] as Map)
            : null,
      );
    });
    try {
      final updated = await Api.updateProfile(body);
      if (!mounted) return;
      // PATCH /users/me returns only the editable fields; replacing the whole
      // profile with it blanked email, plan, stats and sessions. Copy over just
      // what the response owns, keeping everything else from the full profile.
      setState(() => _profile = previous.copyWith(
            name: updated.name.isEmpty ? null : updated.name,
            username: updated.username.isEmpty ? null : updated.username,
            gender: updated.gender,
            avatarUrl: updated.avatarUrl,
            yearOfStudy: updated.yearOfStudy,
            department: updated.department,
            university: updated.university,
            settings: updated.settings,
            privacy: updated.privacy,
          ));
      _toast('Saved');
    } catch (e) {
      if (!mounted) return;
      setState(() => _profile = previous);
      _toast('$e');
    }
  }

  Future<void> _unlinkGithub() async {
    final previous = _profile;
    if (previous == null) return;
    setState(() => _profile = previous.copyWith(hasGithub: false));
    try {
      await Api.unlinkGithub();
      _toast('GitHub unlinked');
    } catch (e) {
      if (!mounted) return;
      setState(() => _profile = previous);
      _toast('$e');
    }
  }

  Future<void> _unlinkGoogle() async {
    final previous = _profile;
    if (previous == null) return;
    setState(() => _profile = previous.copyWith(hasGoogle: false));
    try {
      await Api.unlinkGoogle();
      _toast('Google unlinked');
    } catch (e) {
      if (!mounted) return;
      setState(() => _profile = previous);
      _toast('$e');
    }
  }

  Timer? _tgPoll;
  bool _tgWaiting = false;

  @override
  void dispose() {
    _tgPoll?.cancel();
    super.dispose();
  }

  Future<void> _connectTelegram() async {
    try {
      // Mint on the tap only: a new token invalidates the previous unused one,
      // so polling for status must not create tokens.
      final link = await Api.telegramLinkToken();
      final url = link['link'] as String?;
      if (url == null) {
        _toast('Could not create a connect link — try again');
        return;
      }
      final ok =
          await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      if (!ok) {
        _toast('Could not open Telegram');
        return;
      }
      _toast('Tap Start in Telegram — you will be linked automatically');
      _tgPoll?.cancel();
      if (mounted) setState(() => _tgWaiting = true);
      final started = DateTime.now();
      _tgPoll = Timer.periodic(const Duration(seconds: 3), (timer) async {
        if (DateTime.now().difference(started) > const Duration(minutes: 3)) {
          timer.cancel();
          if (mounted) setState(() => _tgWaiting = false);
          return;
        }
        try {
          final next = await Api.telegramLink();
          if (next['linked'] == true) {
            timer.cancel();
            if (!mounted) return;
            setState(() => _tgWaiting = false);
            _toast('Telegram connected — bot downloads unlocked');
            _load();
          }
        } catch (_) {
          /* keep polling; a blip should not cancel the wait */
        }
      });
    } catch (e) {
      if (mounted) setState(() => _tgWaiting = false);
      _toast('$e');
    }
  }

  Future<void> _disconnectTelegram() async {
    try {
      await Api.unlinkTelegram();
      _toast('Telegram disconnected — bot downloads paused');
      _load();
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _redeem(String code) async {
    try {
      final r = await Api.redeem(code);
      _toast(r['already'] == true
          ? 'That code is already on this account'
          : 'Gift code applied — Premium extended');
      setState(() => _perks = null);
      _load();
      _loadSubscription();
    } catch (e) {
      _toast('$e');
    }
  }

  Future<void> _downloadReceipt(Map<String, dynamic> receipt) async {
    final id = receipt['id'] as String?;
    final number = receipt['number'] as String? ?? 'receipt';
    if (id == null) return;
    try {
      final bytes = await Api.downloadBytes('/payments/receipts/$id/pdf');
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/$number.pdf');
      await file.writeAsBytes(bytes, flush: true);
      final opened = await launchUrl(Uri.file(file.path),
          mode: LaunchMode.externalApplication);
      if (!opened) _toast('Receipt saved to ${file.path}');
    } catch (e) {
      _toast('Could not build the receipt: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: SafeArea(
          bottom: false,
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    }
    if (!_signedIn) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 126),
            children: [
              SyncourseHeader(title: 'Me', showBack: Navigator.canPop(context)),
              const SizedBox(height: 30),
              _SignedOut(onSignIn: _signIn),
            ],
          ),
        ),
      );
    }
    final p = _profile;
    if (p == null) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 126),
            children: [
              SyncourseHeader(title: 'Me', showBack: Navigator.canPop(context)),
              LoadError(
                message: _error ?? 'The connection dropped on the way in.',
                onRetry: _load,
              ),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.accent,
          backgroundColor: AppColors.surface,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 126),
            children: [
              SyncourseHeader(title: 'Me', showBack: Navigator.canPop(context)),
              _ProfileCard(
                profile: p,
                onEdit: _editProfile,
                onShare: _share,
                onPublic: p.username.isEmpty
                    ? null
                    : () => Navigator.pushNamed(context, '/u/${p.username}'),
                onSignOut: _signOut,
                onAdmin: p.isStaff ? () => _open('$_webApp/admin') : null,
              ),
              _StatGrid(profile: p),
              _Tabs(value: _tab, onChanged: _selectTab),
              const SizedBox(height: 4),
              if (_tab == 'library') _library(p),
              if (_tab == 'stats') _statsTab(),
              if (_tab == 'subscription') _subscriptionTab(p),
              if (_tab == 'settings') _settingsTab(p),
            ],
          ),
        ),
      ),
    );
  }

  Widget _library(UserProfile p) {
    final stats = p.stats;
    final paths = (_stats?['pathProgress'] as List?) ?? const [];
    // Feature gates are server-authoritative; this only hides the door. The
    // routes behind it are gated too.
    final features = FeatureScope.watch(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHead(title: 'Your library'),
        _PanelRows(children: [
          _Row(
            icon: Icons.menu_book_outlined,
            title: 'My Library',
            subtitle: 'Everything you\'ve saved and downloaded',
            onTap: () => Navigator.pushNamed(context, '/my-learning'),
          ),
          _Row(
            icon: Icons.notifications_none,
            title: 'Notifications',
            subtitle: 'Replies, new courses and Premium reminders',
            onTap: () => Navigator.pushNamed(context, '/notifications'),
          ),
          _Row(
            icon: Icons.workspace_premium_outlined,
            title: 'Certificates',
            subtitle: 'View, download or verify a certificate',
            onTap: () => Navigator.pushNamed(context, '/certificates'),
          ),
          _Row(
            icon: Icons.download_for_offline_outlined,
            title: 'Offline library',
            subtitle: 'App-hosted lessons stored on this phone',
            onTap: () => Navigator.pushNamed(context, '/offline'),
          ),
          _Row(
            icon: Icons.credit_card,
            title: 'Premium plans',
            subtitle: p.isPremium
                ? (_upgradeQuote != null
                    ? 'Active — a longer pass is available'
                    : 'Active — manage your plan')
                : 'Unlock every premium course and resource',
            onTap: () => Navigator.pushNamed(context, '/premium'),
          ),
        ]),
        const SectionHead(title: 'Activity'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(
            children: [
              Expanded(
                child: StatTile(
                  icon: Icons.bookmark_border,
                  value: '${stats['saved'] ?? 0}',
                  label: 'SAVED',
                  onTap: () => Navigator.pushNamed(context, '/my-learning',
                      arguments: {'tab': 0}),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: StatTile(
                  icon: Icons.download_outlined,
                  value: '${stats['downloaded'] ?? 0}',
                  label: 'DOWNLOADED',
                  onTap: () => Navigator.pushNamed(context, '/my-learning',
                      arguments: {'tab': 2}),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: StatTile(
                  icon: Icons.favorite_border,
                  value: '${stats['liked'] ?? 0}',
                  label: 'LIKED',
                  onTap: () => Navigator.pushNamed(context, '/my-learning',
                      arguments: {'tab': 1}),
                ),
              ),
            ],
          ),
        ),
        const SectionHead(title: 'Created'),
        _PanelRows(children: [
          _Row(
            icon: Icons.layers_outlined,
            title: 'My lists',
            subtitle:
                '${stats['lists'] ?? 0} list${(stats['lists'] ?? 0) == 1 ? '' : 's'} built',
            onTap: () => Navigator.pushNamed(context, '/lists'),
          ),
          _Row(
            icon: Icons.groups_outlined,
            title: 'Study circles',
            subtitle: 'Walls, members and what your circles are learning',
            onTap: () => Navigator.pushNamed(context, '/circles'),
          ),
        ]),
        if (p.isStaff) ...[
          const SectionHead(title: 'Staff'),
          _PanelRows(children: [
            _Row(
              icon: Icons.rocket_launch_outlined,
              title: 'Feature releases',
              subtitle: 'Preview, release or pull back unfinished shelves',
              onTap: () => Navigator.pushNamed(context, '/features-admin'),
            ),
            _Row(
              icon: Icons.admin_panel_settings_outlined,
              title: 'Admin console',
              subtitle: 'Courses, files, payments and the full web console',
              onTap: () => _open('$_webApp/admin'),
            ),
          ]),
        ],
        const SectionHead(title: 'Explore'),
        _PanelRows(children: [
          _Row(
            icon: Icons.auto_awesome,
            title: 'For you',
            subtitle: 'A shelf built from what you save, rate and download',
            onTap: () => Navigator.pushNamed(context, '/recommendations'),
          ),
          if (features.canSee('books'))
            _Row(
              icon: Icons.menu_book_outlined,
              title: 'Books',
              subtitle: 'Open-licensed and public-domain titles by shelf',
              onTap: () => Navigator.pushNamed(context, '/books'),
            ),
          if (features.canSee('ethiopian'))
            _Row(
              icon: Icons.school_outlined,
              title: 'Ethiopian study material',
              subtitle: 'Notes, slides and exams grouped by year',
              onTap: () => Navigator.pushNamed(context, '/ethiopian'),
            ),
          _Row(
            icon: Icons.new_releases_outlined,
            title: "What's new",
            subtitle: 'Product changes and fixes, newest first',
            onTap: () => Navigator.pushNamed(context, '/updates'),
          ),
          _Row(
            icon: Icons.alt_route,
            title: 'Learning paths',
            subtitle: 'Curated multi-course tracks in a sensible order',
            onTap: () => Navigator.pushNamed(context, '/paths'),
          ),
          _Row(
            icon: Icons.person_search_outlined,
            title: 'Lecturers',
            subtitle: 'The instructors behind the catalogue',
            onTap: () => Navigator.pushNamed(context, '/lecturers'),
          ),
          _Row(
            icon: Icons.account_balance_outlined,
            title: 'Channels & schools',
            subtitle: 'Publishers, universities and companies',
            onTap: () => Navigator.pushNamed(context, '/organizations'),
          ),
        ]),
        const SectionHead(title: 'Get the app'),
        _PanelRows(children: [
          _Row(
            icon: Icons.smartphone,
            title: 'Syncourse for your device',
            subtitle: 'Android APK · Windows · Linux · macOS',
            onTap: () => Navigator.pushNamed(context, '/download'),
          ),
        ]),
        const SectionHead(title: 'Saved learning paths'),
        if (paths.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppColors.surface,
                border: Border.all(color: AppColors.border),
                borderRadius: BorderRadius.circular(14),
              ),
              child: const Text(
                'Paths you save will show up here — curated multi-course tracks that take you from zero to job-ready.',
                style: TextStyle(fontSize: 12, color: AppColors.dim),
              ),
            ),
          )
        else
          _PanelRows(children: [
            for (final p in paths)
              _Row(
                icon: Icons.alt_route,
                title: (p as Map)['title'] as String? ?? '',
                subtitle:
                    '${p['downloaded'] ?? 0}/${p['total'] ?? 0} courses · ${p['pct'] ?? 0}%',
                onTap: () => Navigator.pushNamed(context, '/paths'),
              ),
          ]),
      ],
    );
  }

  Widget _statsTab() {
    if (_statsFailed) {
      return LoadError(
        message: 'The catalogue is still there — try again.',
        onRetry: () {
          setState(() => _stats = null);
          _loadStats();
        },
      );
    }
    if (_statsLoading || _stats == null) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 50),
        child: Center(child: CircularProgressIndicator()),
      );
    }
    final s = _stats!;
    List<Map<String, dynamic>> rows(String key) =>
        ((s[key] as List?) ?? const [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
    final paths = rows('pathProgress');
    final ratings = rows('ratingDistribution');
    final categories = rows('categoryCounts');
    final instructors = rows('instructorCounts');
    final languages = rows('languageCounts');
    final topInstructors = rows('topInstructors');
    final types = rows('contentTypeBreakdown');
    final difficulty = rows('difficultyBreakdown');
    final week = rows('yourWeek');
    final growth = rows('watchlistGrowth');
    final tags = rows('topTags');
    final months = rows('monthlyDownloads');

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHead(title: 'Curated path completion'),
        if (paths.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 16),
            child: Text(
              'Progress against curated learning paths fills in as you download the courses inside them.',
              style: TextStyle(fontSize: 12, color: AppColors.dim),
            ),
          )
        else
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Column(
              children: [
                for (final p in paths)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _BarRow(
                      label: p['title'] as String? ?? '',
                      pct: (p['pct'] as num?)?.toInt() ?? 0,
                    ),
                  ),
              ],
            ),
          ),
        _StatPanel(
          title: 'Your ratings',
          child: _BarList(
            rows: [
              for (final r in ratings)
                (
                  label: '${r['stars']}★',
                  count: (r['count'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
          title: 'Your learning rhythm',
          subtitle: 'Courses downloaded per month',
          child: _ColumnBars(
            data: [
              for (final m in months)
                (
                  label: m['month'] as String? ?? '',
                  count: (m['count'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
            title: 'Categories',
            child: _BarList(rows: [
              for (final r in categories)
                (
                  label: r['label'] as String? ?? '',
                  count: (r['count'] as num?)?.toInt() ?? 0
                )
            ])),
        _StatPanel(
            title: 'Instructors',
            child: _BarList(rows: [
              for (final r in instructors)
                (
                  label: r['label'] as String? ?? '',
                  count: (r['count'] as num?)?.toInt() ?? 0
                )
            ])),
        _StatPanel(
            title: 'Languages',
            child: _BarList(rows: [
              for (final r in languages)
                (
                  label: r['label'] as String? ?? '',
                  count: (r['count'] as num?)?.toInt() ?? 0
                )
            ])),
        _StatPanel(
          title: 'Instructors you learn from most',
          child: topInstructors.isEmpty
              ? const Text('Fills in as you learn.',
                  style: TextStyle(fontSize: 12, color: AppColors.dim))
              : Wrap(
                  spacing: 14,
                  runSpacing: 12,
                  children: [
                    for (final i in topInstructors)
                      SizedBox(
                        width: 68,
                        child: Column(
                          children: [
                            CoverPlate(
                              seed: i['name'] as String? ?? '',
                              imageUrl: i['photoUrl'] as String?,
                              width: 48,
                              height: 48,
                              radius: 24,
                              glyph: '👤',
                            ),
                            const SizedBox(height: 5),
                            Text(
                              i['name'] as String? ?? '',
                              maxLines: 2,
                              textAlign: TextAlign.center,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                  fontSize: 10, color: AppColors.ink4),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
        ),
        _StatPanel(
          title: 'What you learn (by type)',
          child: _PctBars(
            rows: [
              for (final r in types)
                (
                  label: r['label'] as String? ?? '',
                  pct: (r['pct'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
          title: 'By difficulty',
          child: _PctBars(
            rows: [
              for (final r in difficulty)
                (
                  label: r['label'] as String? ?? '',
                  pct: (r['pct'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
          title: 'Your week',
          subtitle: 'Activity by weekday',
          child: _ColumnBars(
            data: [
              for (final d in week)
                (
                  label: d['day'] as String? ?? '',
                  count: (d['count'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
          title: 'Watchlist growth',
          subtitle: 'Courses saved per month',
          child: _ColumnBars(
            data: [
              for (final m in growth)
                (
                  label: m['month'] as String? ?? '',
                  count: (m['count'] as num?)?.toInt() ?? 0
                )
            ],
          ),
        ),
        _StatPanel(
            title: 'Top tags',
            child: _BarList(rows: [
              for (final r in tags)
                (
                  label: r['label'] as String? ?? '',
                  count: (r['count'] as num?)?.toInt() ?? 0
                )
            ])),
      ],
    );
  }

  Widget _subscriptionTab(UserProfile p) {
    final perks = (_perks?['perks'] as List?) ?? const [];
    final room = _perks?['telegramRoomUrl'] as String?;
    final support = _perks?['supportEmail'] as String? ?? _supportEmail;
    final aiQuota = (_perks?['aiQuota'] as Map?) ?? const {};
    final certs = _certs;
    final receipts = _receipts;
    final pending = p.pendingPayment;
    final pendingPlan =
        '${pending?['planName'] ?? 'plan'}'.replaceAll('_', ' ');

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHead(title: 'Subscription'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.all(15),
            decoration: _panelDecoration,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  p.isPremium
                      ? 'You\'re on Premium'
                          '${p.planExpiresAt != null ? ' until ${_date(p.planExpiresAt)}.' : '.'} '
                          'Every premium course, resource and download is open on this account.'
                      : 'Browsing, lists and tracking are yours. Premium courses, resources and their files need a pass.',
                  style: const TextStyle(fontSize: 13, height: 1.55),
                ),
                if (p.isPremium && _upgradeQuote != null) ...[
                  const SizedBox(height: 8),
                  const Text(
                    'A longer pass is available. The unused part of your current pass is credited, so you only pay the difference.',
                    style: TextStyle(
                        fontSize: 12, height: 1.5, color: AppColors.dim),
                  ),
                  const SizedBox(height: 10),
                  FilledButton(
                    onPressed: () => Navigator.pushNamed(context, '/premium'),
                    child: Text(
                        'Upgrade to ${_planLabel[_upgradeQuote!.planId] ?? _upgradeQuote!.planId}'),
                  ),
                ] else if (p.isPremium) ...[
                  const SizedBox(height: 10),
                  OutlinedButton(
                    onPressed: () => Navigator.pushNamed(context, '/premium'),
                    child: const Text('Manage plan'),
                  ),
                ],
              ],
            ),
          ),
        ),
        if (pending != null) ...[
          const SizedBox(height: 10),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: AppColors.accentSoft,
                border:
                    Border.all(color: AppColors.accent.withValues(alpha: .4)),
                borderRadius: BorderRadius.circular(14),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Payment pending — $pendingPlan via ${pending['paymentMethod'] ?? 'bank'}',
                    style: const TextStyle(
                        fontSize: 12.5, fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'We\'re confirming your payment of ${pending['amount'] ?? ''} ETB. It usually takes a few minutes.',
                    style:
                        const TextStyle(fontSize: 11.5, color: AppColors.ink4),
                  ),
                  const SizedBox(height: 8),
                  FilledButton(
                    onPressed: () => Navigator.pushNamed(context, '/premium'),
                    child: const Text('Finish your payment'),
                  ),
                ],
              ),
            ),
          ),
        ],
        const SectionHead(title: 'What Premium unlocks'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Column(
            children: [
              for (final perk in perks.isEmpty
                  ? const [
                      {
                        'id': 'offline',
                        'label': 'Offline library',
                        'detail': 'Save app-hosted lessons for offline study.'
                      },
                      {
                        'id': 'certificates',
                        'label': 'Certificates',
                        'detail': 'A numbered certificate per finished course.'
                      },
                      {
                        'id': 'ai',
                        'label': 'Bigger AI quota',
                        'detail': 'A much larger daily assistant allowance.'
                      },
                      {
                        'id': 'early',
                        'label': 'Early access',
                        'detail': 'New lesson drops reach you first.'
                      },
                    ]
                  : perks)
                Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.all(13),
                  decoration: _panelDecoration,
                  child: Row(
                    children: [
                      const Icon(Icons.bolt, size: 17, color: AppColors.accent),
                      const SizedBox(width: 11),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('${(perk as Map)['label'] ?? ''}',
                                style: const TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w800)),
                            const SizedBox(height: 2),
                            Text('${perk['detail'] ?? ''}',
                                style: const TextStyle(
                                    fontSize: 11, color: AppColors.dim)),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
        if (room != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
            child: OutlinedButton.icon(
              onPressed: () => _open(room),
              icon: const Icon(Icons.chat_bubble_outline, size: 15),
              label: const Text('Open the Premium members\' room'),
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
          child: GestureDetector(
            onTap: () => Navigator.pushNamed(context, '/support'),
            child: Text(
              'Priority support: $support · assistant allowance: ${aiQuota['premium'] ?? 1000} questions/day on Premium.',
              style: const TextStyle(
                  fontSize: 11,
                  color: AppColors.dim,
                  decoration: TextDecoration.underline,
                  decorationColor: AppColors.border),
            ),
          ),
        ),
        if (!p.isPremium)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pushNamed(context, '/premium'),
                child: const Text('Go Premium'),
              ),
            ),
          ),
        const SectionHead(
          title: 'Certificates',
          onSeeAll: null,
        ),
        if (certs == null)
          const _MutedPanel('Loading your certificates…')
        else if (certs.isEmpty)
          const _MutedPanel(
            'No certificates yet. Open a course, mark every lesson or module complete, then issue the certificate from the course page.',
          )
        else
          _PanelRows(children: [
            for (final c in certs)
              _Row(
                icon: Icons.workspace_premium_outlined,
                title: c['courseTitle'] as String? ?? '',
                subtitle: c['serial'] as String? ?? '',
                trailingLabel: 'View',
                onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => CertificatesScreen(
                        initialSerial: c['serial'] as String?),
                  ),
                ),
              ),
          ]),
        const SectionHead(title: 'Payment receipts'),
        if (receipts == null)
          const _MutedPanel('Loading your receipts…')
        else if (receipts.isEmpty)
          const _MutedPanel(
              'Receipts appear here after a payment is approved by the bank.')
        else
          _PanelRows(children: [
            for (final r in receipts)
              _Row(
                icon: Icons.receipt_long_outlined,
                title: '${r['number'] ?? ''} · ${r['planName'] ?? ''}',
                subtitle:
                    '${_money(r['amount'])} ${r['currency'] ?? 'ETB'} · ${_date(r['createdAt'] as String?)}',
                trailingLabel: 'PDF',
                onTap: () => _downloadReceipt(r),
              ),
          ]),
        const SectionHead(title: 'Gift code'),
        _GiftPanel(onRedeem: _redeem),
        const SectionHead(title: 'Certificate and receipt details'),
        const Padding(
          padding: EdgeInsets.symmetric(horizontal: 16),
          child: Text(
            'Certificates record that you marked every lesson or module complete. They are not exams or accreditation. Receipts are issued for approved payments only and carry the bank reference.',
            style: TextStyle(fontSize: 11, height: 1.7, color: AppColors.dim),
          ),
        ),
      ],
    );
  }

  Widget _settingsTab(UserProfile p) {
    final settings = p.settings ?? const <String, dynamic>{};
    final privacy = p.privacy ?? const <String, dynamic>{};
    final supportEmail =
        (_perks?['supportEmail'] as String?)?.trim().isNotEmpty == true
            ? (_perks!['supportEmail'] as String).trim()
            : (_supportEmail ?? '');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHead(title: 'Support'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Container(
            padding: const EdgeInsets.all(15),
            decoration: _panelDecoration,
            child: Row(
              children: [
                const Icon(Icons.chat_bubble_outline,
                    size: 19, color: AppColors.accent),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Contact support',
                          style: TextStyle(
                              fontSize: 13, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 2),
                      const Text(
                        'Questions about billing, accounts or a course? We reply within 3 business days.',
                        style: TextStyle(fontSize: 11, color: AppColors.dim),
                      ),
                      if (supportEmail.isNotEmpty)
                        GestureDetector(
                          onTap: () => _open('mailto:$supportEmail'),
                          child: Text(
                            supportEmail,
                            style: const TextStyle(
                                fontSize: 11, color: AppColors.accent),
                          ),
                        ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: () => Navigator.pushNamed(context, '/support'),
                  child: const Text('Message'),
                ),
              ],
            ),
          ),
        ),
        const SectionHead(title: 'Account'),
        _PanelRows(children: [
          _PlainRow(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(Icons.mail_outline,
                        size: 14, color: AppColors.dim),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(p.email,
                          style: const TextStyle(
                              fontSize: 12.5, color: AppColors.ink2)),
                    ),
                    Text(p.isVerified ? '✓ Verified' : 'Unverified',
                        style: TextStyle(
                            fontSize: 10.5,
                            color: p.isVerified
                                ? AppColors.success
                                : AppColors.dim)),
                  ],
                ),
                const SizedBox(height: 4),
                Text('Member since ${_date(p.memberSince.toIso8601String())}',
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.dim)),
              ],
            ),
          ),
          _PlainRow(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Sign-in provider',
                    style: TextStyle(fontSize: 12.5)),
                const SizedBox(height: 2),
                Text(
                  [
                    if (p.hasGoogle) 'Google',
                    if (p.hasGithub) 'GitHub',
                    if (p.hasPassword) 'Password',
                  ].join(' · ').isEmpty
                      ? 'None'
                      : [
                          if (p.hasGoogle) 'Google',
                          if (p.hasGithub) 'GitHub',
                          if (p.hasPassword) 'Password',
                        ].join(' · '),
                  style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
                ),
              ],
            ),
          ),
          _PlainRow(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Study profile',
                          style: TextStyle(fontSize: 12.5)),
                      const SizedBox(height: 2),
                      Text(
                        [
                          if (p.yearOfStudy != null) 'Year ${p.yearOfStudy}',
                          if ((p.department ?? '').isNotEmpty) p.department!,
                          if ((p.university ?? '').isNotEmpty) p.university!,
                        ].join(' · ').isEmpty
                            ? 'Not set — powers the “For your year” shelf'
                            : [
                                if (p.yearOfStudy != null)
                                  'Year ${p.yearOfStudy}',
                                if ((p.department ?? '').isNotEmpty)
                                  p.department!,
                                if ((p.university ?? '').isNotEmpty)
                                  p.university!,
                              ].join(' · '),
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: _editProfile,
                  child: Text(p.yearOfStudy != null ||
                          (p.department ?? '').isNotEmpty ||
                          (p.university ?? '').isNotEmpty
                      ? 'Edit'
                      : 'Set up'),
                ),
              ],
            ),
          ),
          _PlainRow(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Interests', style: TextStyle(fontSize: 12.5)),
                      const SizedBox(height: 2),
                      Text(
                        p.interests.isEmpty
                            ? 'None chosen — pick up to eight topics'
                            : '${p.interests.length}/8 selected · ${p.interests.join(' · ')}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: _editProfile,
                  child: Text(p.interests.isEmpty ? 'Choose' : 'Edit'),
                ),
              ],
            ),
          ),
        ]),
        const SectionHead(title: 'Sign-in methods'),
        _PanelRows(children: [
          _PlainRow(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Google', style: TextStyle(fontSize: 12.5)),
                      const SizedBox(height: 2),
                      Text(
                        p.hasGoogle
                            ? 'Linked'
                            : 'Not linked — sign in with Google once to link it',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                if (p.hasGoogle)
                  OutlinedButton(
                    onPressed: _unlinkGoogle,
                    style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 12, vertical: 7),
                        textStyle: const TextStyle(fontSize: 11)),
                    child: const Text('Unlink'),
                  ),
              ],
            ),
          ),
          _PlainRow(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('GitHub', style: TextStyle(fontSize: 12.5)),
                      const SizedBox(height: 2),
                      Text(
                        p.hasGithub
                            ? 'Linked'
                            : 'Not linked — sign in with GitHub once to link it',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                if (p.hasGithub)
                  OutlinedButton(
                    onPressed: _unlinkGithub,
                    style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 12, vertical: 7),
                        textStyle: const TextStyle(fontSize: 11)),
                    child: const Text('Unlink'),
                  ),
              ],
            ),
          ),
          _PlainRow(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Password', style: TextStyle(fontSize: 12.5)),
                      const SizedBox(height: 2),
                      Text(
                        p.hasPassword
                            ? 'Set'
                            : 'Not set — add one to sign in without Google',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: _changePassword,
                  child: Text(p.hasPassword ? 'Change' : 'Set password'),
                ),
              ],
            ),
          ),
        ]),
        const SectionHead(title: 'Telegram delivery'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.all(15),
            decoration: _panelDecoration,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Bot downloads — free and Premium — go only to a connected account. One tap links this login to your Telegram.',
                  style: const TextStyle(fontSize: 12, color: AppColors.dim),
                ),
                const SizedBox(height: 10),
                if (_tgWaiting) ...[
                  const Row(
                    children: [
                      SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2)),
                      SizedBox(width: 8),
                      Expanded(
                        child: Text(
                            'Waiting for Telegram… tap Start in the bot.',
                            style:
                                TextStyle(fontSize: 12, color: AppColors.ink3)),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                ],
                if (p.telegramLinked) ...[
                  Row(
                    children: [
                      const Icon(Icons.check_circle,
                          size: 16, color: AppColors.success),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          p.telegramUsername == null
                              ? 'Connected'
                              : 'Connected as @${p.telegramUsername}',
                          style: const TextStyle(
                              fontSize: 13, color: AppColors.success),
                        ),
                      ),
                    ],
                  ),
                  Wrap(
                    spacing: 4,
                    children: [
                      TextButton(
                        onPressed: _tgWaiting ? null : _connectTelegram,
                        child: const Text('Move Telegram'),
                      ),
                      TextButton(
                        onPressed: _tgWaiting ? null : _disconnectTelegram,
                        child: const Text('Disconnect'),
                      ),
                    ],
                  ),
                ] else
                  FilledButton(
                    onPressed: _tgWaiting ? null : _connectTelegram,
                    child: const Text('Connect Telegram'),
                  ),
              ],
            ),
          ),
        ),
        const SectionHead(title: 'Playback'),
        _PanelRows(children: [
          _SwitchRow(
            title: 'Autoplay next lesson',
            subtitle: 'Automatically start the next lesson when one finishes',
            value: settings['autoplayNext'] == true,
            onChanged: (v) => _saveSettings({
              'settings': {...settings, 'autoplayNext': v},
            }),
          ),
          _SwitchRow(
            title: 'Autoplay previews',
            subtitle: 'Play course trailers when browsing',
            value: settings['previewAutoplay'] == true,
            onChanged: (v) => _saveSettings({
              'settings': {...settings, 'previewAutoplay': v},
            }),
          ),
        ]),
        const SectionHead(title: 'What can others see'),
        _PanelRows(children: [
          for (final p in const [
            (
              key: 'downloadHistory',
              label: 'Download history',
              desc:
                  'Courses you\'ve downloaded, on your public page and in the activity feed'
            ),
            (
              key: 'reviews',
              label: 'Reviews',
              desc:
                  'Ratings and written reviews, on your public page and in the activity feed'
            ),
            (
              key: 'watchlist',
              label: 'Saved',
              desc:
                  'Courses you\'ve saved, on your public page and in the activity feed'
            ),
            (
              key: 'likes',
              label: 'Likes',
              desc:
                  'Courses you\'ve liked, on your public page and in the activity feed'
            ),
          ])
            _PrivacyRow(
              label: p.label,
              description: p.desc,
              value: (privacy[p.key] as String?) ?? 'everyone',
              onChanged: (v) => _saveSettings({
                'privacy': {...privacy, p.key: v},
              }),
            ),
        ]),
        const SectionHead(title: 'App'),
        _PanelRows(children: [
          AnimatedBuilder(
            animation: AppUpdater.instance,
            builder: (context, _) {
              final updater = AppUpdater.instance;
              final release = updater.release;
              final pct = updater.downloadProgress == null
                  ? null
                  : (updater.downloadProgress! * 100).clamp(0, 100);
              final subtitle = release != null
                  ? updater.downloading
                      ? pct == null
                          ? 'Downloading ${release.label}…'
                          : 'Downloading ${release.label}… ${pct.toStringAsFixed(0)}%'
                      : updater.autoError != null
                          ? updater.autoError!
                          : '${release.label} is ready — installs over this build, nothing is deleted.'
                  : updater.checking
                      ? 'Checking for a newer build…'
                      : 'You are on ${updater.currentLabel}. Tap to check for a newer build.';
              return _Row(
                icon: Icons.system_update_alt,
                title: 'App update',
                subtitle: subtitle,
                trailingLabel:
                    release != null && !updater.downloading ? 'Update' : null,
                onTap: () async {
                  if (release != null) {
                    await showUpdateSheet(context);
                    return;
                  }
                  await updater.check(force: true);
                  if (!context.mounted) return;
                  if (updater.hasUpdate) {
                    await showUpdateSheet(context);
                  } else {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(updater.error != null
                            ? 'Could not reach the release server. Try again.'
                            : 'You are on the newest build.'),
                      ),
                    );
                  }
                },
              );
            },
          ),
          AnimatedBuilder(
            animation: AppUpdater.instance,
            builder: (context, _) {
              final updater = AppUpdater.instance;
              return _SwitchRow(
                title: 'Install updates automatically',
                subtitle: updater.autoUpdate
                    ? 'Download a new build when it is published and open the installer. Android still asks you to confirm.'
                    : 'Only check for updates and tell me; I will tap Update myself.',
                value: updater.autoUpdate,
                onChanged: (v) => updater.setAutoUpdate(v),
              );
            },
          ),
        ]),
        const SizedBox(height: 8),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: TextButton.icon(
            onPressed: _signOut,
            icon: const Icon(Icons.logout, size: 16, color: AppColors.danger),
            label: const Text('Sign out',
                style: TextStyle(color: AppColors.danger)),
          ),
        ),
      ],
    );
  }
}

const _panelDecoration = BoxDecoration(
  color: AppColors.surface,
  border: Border.fromBorderSide(BorderSide(color: AppColors.border)),
  borderRadius: BorderRadius.all(Radius.circular(14)),
);

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Text(text,
          style: const TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w700,
              color: AppColors.dim)),
    );
  }
}

class _SignedOut extends StatelessWidget {
  const _SignedOut({required this.onSignIn});
  final VoidCallback onSignIn;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(18),
        ),
        child: Column(
          children: [
            const Icon(Icons.account_circle_outlined,
                size: 44, color: AppColors.accent),
            const SizedBox(height: 12),
            const Text('Sign in to Syncourse',
                style: TextStyle(
                    fontSize: 21,
                    fontWeight: FontWeight.w900,
                    letterSpacing: -0.5,
                    color: AppColors.text)),
            const SizedBox(height: 6),
            const Text(
              'Your library, progress, lists and certificates live on your account across web, app and Telegram.',
              textAlign: TextAlign.center,
              style:
                  TextStyle(fontSize: 12.5, height: 1.55, color: AppColors.dim),
            ),
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                  onPressed: onSignIn, child: const Text('Sign in')),
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton(
                onPressed: () => Navigator.pushNamed(context, '/browse'),
                child: const Text('Browse instead'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ProfileCard extends StatelessWidget {
  const _ProfileCard({
    required this.profile,
    required this.onEdit,
    required this.onShare,
    required this.onSignOut,
    this.onPublic,
    this.onAdmin,
  });

  final UserProfile profile;
  final VoidCallback onEdit, onShare, onSignOut;
  final VoidCallback? onPublic;
  final VoidCallback? onAdmin;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: Container(
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFF4A3517), Color(0xFF1A1611)],
            ),
            border: Border.all(color: AppColors.border),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 10, 0),
                child: Row(
                  children: [
                    const Expanded(
                      child: Text('YOUR SYNCOURSE',
                          style: TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 1.1,
                              color: AppColors.accent)),
                    ),
                    IconButton(
                      tooltip: 'Edit profile',
                      onPressed: onEdit,
                      icon: const Icon(Icons.settings,
                          size: 16, color: AppColors.ink3),
                    ),
                    IconButton(
                      tooltip: 'Share profile',
                      onPressed: onShare,
                      icon: const Icon(Icons.share,
                          size: 16, color: AppColors.ink3),
                    ),
                    if (onPublic != null)
                      IconButton(
                        tooltip: 'See your public page',
                        onPressed: onPublic,
                        icon: const Icon(Icons.person_outline,
                            size: 16, color: AppColors.ink3),
                      ),
                    if (onAdmin != null)
                      IconButton(
                        tooltip: 'Admin console',
                        onPressed: onAdmin,
                        icon: const Icon(Icons.build_outlined,
                            size: 16, color: AppColors.ink3),
                      ),
                    IconButton(
                      tooltip: 'Sign out',
                      onPressed: onSignOut,
                      icon: const Icon(Icons.logout,
                          size: 16, color: AppColors.danger),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 18),
                child: Row(
                  children: [
                    CoverPlate(
                      seed: profile.name,
                      imageUrl: profile.avatarUrl,
                      width: 66,
                      height: 66,
                      radius: 33,
                      glyph: profile.name.isEmpty
                          ? '?'
                          : profile.name[0].toUpperCase(),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(profile.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                        fontSize: 24,
                                        fontWeight: FontWeight.w900,
                                        letterSpacing: -0.7,
                                        color: AppColors.text)),
                              ),
                              if (profile.isVerified)
                                const Padding(
                                  padding: EdgeInsets.only(left: 5),
                                  child: Icon(Icons.check_circle,
                                      size: 15, color: AppColors.accent),
                                ),
                            ],
                          ),
                          const SizedBox(height: 3),
                          Text(
                            '@${profile.username}'
                            ' · Member since ${_date(profile.memberSince.toIso8601String())}',
                            maxLines: 2,
                            style: const TextStyle(
                                fontSize: 11.5, color: AppColors.ink4),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _StatGrid extends StatelessWidget {
  const _StatGrid({required this.profile});
  final UserProfile profile;

  @override
  Widget build(BuildContext context) {
    final entries = [
      ('DOWNLOADED', profile.stats['downloaded'] ?? 0),
      ('SAVED', profile.stats['saved'] ?? 0),
      ('LIKED', profile.stats['liked'] ?? 0),
      ('LISTS', profile.stats['lists'] ?? 0),
      ('REVIEWS', profile.stats['reviews'] ?? 0),
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: _panelDecoration,
        child: Row(
          children: [
            for (var i = 0; i < entries.length; i++) ...[
              if (i > 0)
                Container(width: 1, height: 26, color: AppColors.border),
              Expanded(
                child: Column(
                  children: [
                    Text('${entries[i].$2}',
                        style: const TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                            color: AppColors.text)),
                    const SizedBox(height: 2),
                    Text(entries[i].$1,
                        style: const TextStyle(
                            fontSize: 8,
                            letterSpacing: .6,
                            color: AppColors.dim)),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _Tabs extends StatelessWidget {
  const _Tabs({required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    const tabs = [
      (value: 'library', label: 'Library', icon: Icons.local_library_outlined),
      (value: 'stats', label: 'Stats', icon: Icons.bar_chart),
      (value: 'subscription', label: 'Subscription', icon: Icons.credit_card),
      (value: 'settings', label: 'Settings', icon: Icons.settings_outlined),
    ];
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: AppColors.surfaceSunk,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          for (final t in tabs)
            Expanded(
              child: GestureDetector(
                onTap: () => onChanged(t.value),
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 160),
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  decoration: BoxDecoration(
                    color: value == t.value
                        ? AppColors.surfaceRaised
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Column(
                    children: [
                      Icon(t.icon,
                          size: 15,
                          color: value == t.value
                              ? AppColors.accent
                              : AppColors.dim),
                      const SizedBox(height: 3),
                      Text(t.label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w700,
                              color: value == t.value
                                  ? AppColors.ink1
                                  : AppColors.dim)),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _PanelRows extends StatelessWidget {
  const _PanelRows({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        decoration: _panelDecoration,
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            for (var i = 0; i < children.length; i++) ...[
              if (i > 0) const Divider(height: 1, color: AppColors.border),
              children[i],
            ],
          ],
        ),
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({
    required this.icon,
    required this.title,
    this.subtitle,
    required this.onTap,
    this.trailingLabel,
  });

  final IconData icon;
  final String title;
  final String? subtitle;
  final VoidCallback onTap;
  final String? trailingLabel;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          children: [
            Container(
              width: 32,
              height: 32,
              decoration: BoxDecoration(
                color: AppColors.accentSoft,
                borderRadius: BorderRadius.circular(9),
              ),
              child: Icon(icon, size: 16, color: AppColors.accent),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title,
                      style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: AppColors.ink1)),
                  if (subtitle != null) ...[
                    const SizedBox(height: 2),
                    Text(subtitle!,
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim)),
                  ],
                ],
              ),
            ),
            if (trailingLabel != null)
              Text(trailingLabel!,
                  style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: AppColors.accent)),
            const SizedBox(width: 4),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }
}

class _PlainRow extends StatelessWidget {
  const _PlainRow({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(14),
      child: child,
    );
  }
}

class _MutedPanel extends StatelessWidget {
  const _MutedPanel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(15),
        decoration: _panelDecoration,
        child: Text(text,
            style: const TextStyle(
                fontSize: 12, height: 1.55, color: AppColors.dim)),
      ),
    );
  }
}

class _StatPanel extends StatelessWidget {
  const _StatPanel({required this.title, required this.child, this.subtitle});
  final String title;
  final String? subtitle;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(15),
        decoration: _panelDecoration,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title,
                style:
                    const TextStyle(fontSize: 14, fontWeight: FontWeight.w800)),
            if (subtitle != null) ...[
              const SizedBox(height: 2),
              Text(subtitle!,
                  style: const TextStyle(fontSize: 10.5, color: AppColors.dim)),
            ],
            const SizedBox(height: 12),
            child,
          ],
        ),
      ),
    );
  }
}

class _BarRow extends StatelessWidget {
  const _BarRow({required this.label, required this.pct, this.count});
  final String label;
  final int pct;
  final int? count;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        SizedBox(
          width: 82,
          child: Text(label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 11, color: AppColors.ink3)),
        ),
        Expanded(
          child: ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              value: (pct.clamp(0, 100)) / 100,
              minHeight: 6,
              backgroundColor: AppColors.surfaceRaised,
              valueColor: const AlwaysStoppedAnimation<Color>(AppColors.accent),
            ),
          ),
        ),
        const SizedBox(width: 8),
        SizedBox(
          width: 34,
          child: Text('${count ?? pct}${count == null ? '%' : ''}',
              textAlign: TextAlign.right,
              style: const TextStyle(fontSize: 10.5, color: AppColors.ink4)),
        ),
      ],
    );
  }
}

class _BarList extends StatelessWidget {
  const _BarList({required this.rows});
  final List<({String label, int count})> rows;

  @override
  Widget build(BuildContext context) {
    if (rows.isEmpty) {
      return const Text('Nothing here yet.',
          style: TextStyle(fontSize: 12, color: AppColors.dim));
    }
    final max = rows.map((r) => r.count).fold<int>(1, (a, b) => b > a ? b : a);
    return Column(
      children: [
        for (final r in rows)
          Padding(
            padding: const EdgeInsets.only(bottom: 7),
            child: _BarRow(
              label: r.label,
              pct: ((r.count / max) * 100).round(),
              count: r.count,
            ),
          ),
      ],
    );
  }
}

class _PctBars extends StatelessWidget {
  const _PctBars({required this.rows});
  final List<({String label, int pct})> rows;

  @override
  Widget build(BuildContext context) {
    if (rows.isEmpty) {
      return const Text('Nothing here yet.',
          style: TextStyle(fontSize: 12, color: AppColors.dim));
    }
    return Column(
      children: [
        for (final r in rows)
          Padding(
            padding: const EdgeInsets.only(bottom: 7),
            child: _BarRow(label: r.label, pct: r.pct, count: r.pct),
          ),
      ],
    );
  }
}

class _ColumnBars extends StatelessWidget {
  const _ColumnBars({required this.data});
  final List<({String label, int count})> data;

  @override
  Widget build(BuildContext context) {
    if (data.isEmpty) {
      return const Text('Nothing here yet.',
          style: TextStyle(fontSize: 12, color: AppColors.dim));
    }
    final max = data.map((d) => d.count).fold<int>(1, (a, b) => b > a ? b : a);
    return SizedBox(
      height: 92,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          for (final d in data)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Text('${d.count}',
                        style: const TextStyle(
                            fontSize: 8.5, color: AppColors.dim)),
                    const SizedBox(height: 3),
                    Container(
                      height: 6 + (54 * (d.count / max)),
                      decoration: BoxDecoration(
                        color: d.count == 0
                            ? AppColors.surfaceRaised
                            : AppColors.accent,
                        borderRadius: BorderRadius.circular(4),
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(d.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style:
                            const TextStyle(fontSize: 8, color: AppColors.dim)),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _SwitchRow extends StatelessWidget {
  const _SwitchRow({
    required this.title,
    required this.subtitle,
    required this.value,
    required this.onChanged,
  });

  final String title, subtitle;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return _PlainRow(
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontSize: 12.5)),
                const SizedBox(height: 2),
                Text(subtitle,
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.dim)),
              ],
            ),
          ),
          Switch(
            value: value,
            activeThumbColor: AppColors.accent,
            onChanged: onChanged,
          ),
        ],
      ),
    );
  }
}

class _PrivacyRow extends StatelessWidget {
  const _PrivacyRow({
    required this.label,
    required this.description,
    required this.value,
    required this.onChanged,
  });

  final String label, description, value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return _PlainRow(
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: const TextStyle(fontSize: 12.5)),
                const SizedBox(height: 2),
                Text(description,
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.dim)),
              ],
            ),
          ),
          DropdownButtonHideUnderline(
            child: DropdownButton<String>(
              value: value,
              dropdownColor: AppColors.surfaceRaised,
              style: const TextStyle(fontSize: 11.5, color: AppColors.ink2),
              items: const [
                DropdownMenuItem(value: 'everyone', child: Text('Everyone')),
                DropdownMenuItem(value: 'friends', child: Text('Friends only')),
                DropdownMenuItem(value: 'nobody', child: Text('Only me')),
              ],
              onChanged: (v) {
                if (v != null) onChanged(v);
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _GiftPanel extends StatefulWidget {
  const _GiftPanel({required this.onRedeem});
  final Future<void> Function(String code) onRedeem;

  @override
  State<_GiftPanel> createState() => _GiftPanelState();
}

class _GiftPanelState extends State<_GiftPanel> {
  final _controller = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        padding: const EdgeInsets.all(15),
        decoration: _panelDecoration,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Got a pass from a friend or a promotion? Redeeming it extends Premium on this account.',
              style: TextStyle(fontSize: 12, color: AppColors.dim),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _controller,
                    textCapitalization: TextCapitalization.characters,
                    decoration: const InputDecoration(hintText: 'SYN-XXXXXXXX'),
                    onChanged: (v) {
                      final upper = v.toUpperCase();
                      if (upper != v) {
                        _controller.value = TextEditingValue(
                          text: upper,
                          selection:
                              TextSelection.collapsed(offset: upper.length),
                        );
                      }
                      setState(() {});
                    },
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: _busy || _controller.text.trim().length < 3
                      ? null
                      : () async {
                          setState(() => _busy = true);
                          await widget.onRedeem(_controller.text.trim());
                          _controller.clear();
                          if (mounted) setState(() => _busy = false);
                        },
                  child: Text(_busy ? 'Checking…' : 'Redeem'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
