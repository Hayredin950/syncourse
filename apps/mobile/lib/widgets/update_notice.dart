import 'dart:io';

import 'package:flutter/material.dart';

import '../theme.dart';
import '../updater.dart';

/// The quiet update prompt. It appears on Home only when the manifest names a
/// newer build, and "Later" hides it for that version. Nothing blocks the app.
class UpdateNotice extends StatelessWidget {
  const UpdateNotice({super.key});

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: AppUpdater.instance,
      builder: (context, _) {
        final updater = AppUpdater.instance;
        if (!updater.hasUpdate || updater.dismissed) {
          return const SizedBox.shrink();
        }
        final release = updater.release!;
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
          child: Container(
            padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
            decoration: BoxDecoration(
              color: AppColors.surface,
              border:
                  Border.all(color: AppColors.accent.withValues(alpha: .45)),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Row(
              children: [
                const Icon(Icons.system_update_alt,
                    size: 19, color: AppColors.accent),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Update available · ${release.label}',
                          style: const TextStyle(
                              fontSize: 13, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 2),
                      Text(
                        Platform.isAndroid
                            ? 'Install it in place — your library and sign-in stay as they are.'
                            : 'A newer build is published for your platform.',
                        style: const TextStyle(
                            fontSize: 11, height: 1.4, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: () => showUpdateSheet(context),
                  child: const Text('Update'),
                ),
                IconButton(
                  tooltip: 'Later',
                  visualDensity: VisualDensity.compact,
                  onPressed: updater.dismiss,
                  icon: const Icon(Icons.close, size: 16, color: AppColors.dim),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// The launch prompt. Modern apps ask once per launch until the reader takes
/// the update; "Later" closes it for this run only, so it is back next time.
/// Returns true when the reader chose to update.
Future<bool> showUpdateDialog(BuildContext context) async {
  final updater = AppUpdater.instance;
  final release = updater.release;
  if (release == null) return false;
  final go = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      icon: const Icon(Icons.system_update_alt,
          size: 34, color: AppColors.accent),
      title: const Text('Update available',
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
      content: Text(
        Platform.isAndroid
            ? 'Syncourse ${release.label} is ready. It installs over this build — your library, downloads and sign-in stay as they are.'
            : 'Syncourse ${release.label} is ready for your platform.',
        style:
            const TextStyle(fontSize: 13, height: 1.55, color: AppColors.ink3),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context, false),
          child: const Text('Later'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(context, true),
          child: Text(Platform.isAndroid ? 'Update' : 'Get it'),
        ),
      ],
    ),
  );
  if (go == true && context.mounted) {
    await showUpdateSheet(context);
  }
  return go == true;
}

/// The update sheet: what is new, then download + install with real progress.
Future<void> showUpdateSheet(BuildContext context) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
    ),
    builder: (_) => const _UpdateSheet(),
  );
}

class _UpdateSheet extends StatefulWidget {
  const _UpdateSheet();

  @override
  State<_UpdateSheet> createState() => _UpdateSheetState();
}

class _UpdateSheetState extends State<_UpdateSheet> {
  double? _progress;
  bool _busy = false;
  bool _done = false;
  String? _error;

  Future<void> _install() async {
    final updater = AppUpdater.instance;
    final release = updater.release;
    if (release == null) return;
    if (!Platform.isAndroid) {
      await updater.openDownloadPage();
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _progress = 0;
    });
    try {
      final apk = await updater.download(
        release,
        onProgress: (p) {
          if (mounted) setState(() => _progress = p);
        },
      );
      if (!mounted) return;
      setState(() => _done = true);
      await updater.install(apk);
    } catch (e) {
      if (mounted) setState(() => _error = friendlyUpdateError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final updater = AppUpdater.instance;
    final release = updater.release;
    final pct = _progress == null ? null : (_progress! * 100).clamp(0, 100);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
            20, 18, 20, 22 + MediaQuery.viewInsetsOf(context).bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.system_update_alt,
                    size: 22, color: AppColors.accent),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    release == null
                        ? 'App update'
                        : 'Update to ${release.label}',
                    style: const TextStyle(
                        fontSize: 19, fontWeight: FontWeight.w800),
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close, size: 18),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              release == null
                  ? 'You are on ${updater.currentLabel}.'
                  : 'You are on ${updater.currentLabel}. ${Platform.isAndroid ? 'The new build installs over this one; nothing is deleted.' : 'Download the build for your platform from the releases page.'}',
              style: const TextStyle(
                  fontSize: 12, height: 1.5, color: AppColors.dim),
            ),
            if (readableNotes(release) != null) ...[
              const SizedBox(height: 12),
              Container(
                constraints: const BoxConstraints(maxHeight: 180),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.bg,
                  border: Border.all(color: AppColors.border),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: SingleChildScrollView(
                  child: Text(
                    readableNotes(release)!,
                    style: const TextStyle(
                        fontSize: 11.5, height: 1.6, color: AppColors.ink3),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 14),
            if (_busy || _done) ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(999),
                child: LinearProgressIndicator(
                  value: _done ? 1 : _progress,
                  minHeight: 6,
                  backgroundColor: AppColors.surfaceRaised,
                  color: AppColors.accent,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                _done
                    ? 'Downloaded — confirm the install in the system sheet.'
                    : pct == null
                        ? 'Downloading…'
                        : 'Downloading… ${pct.toStringAsFixed(0)}%',
                style: const TextStyle(fontSize: 11, color: AppColors.dim),
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!,
                  style:
                      const TextStyle(fontSize: 12, color: AppColors.danger)),
              const SizedBox(height: 4),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: updater.openDownloadPage,
                  child: const Text('Open the download page instead'),
                ),
              ),
            ],
            const SizedBox(height: 14),
            FilledButton.icon(
              onPressed: _busy ? null : _install,
              icon: const Icon(Icons.download, size: 16),
              label: Text(
                Platform.isAndroid
                    ? (_busy ? 'Preparing…' : 'Download & install')
                    : 'Open the download page',
              ),
            ),
            const SizedBox(height: 6),
            TextButton(
              onPressed: _busy
                  ? null
                  : () async {
                      await updater.dismiss();
                      if (context.mounted) Navigator.pop(context);
                    },
              child: const Text('Later'),
            ),
          ],
        ),
      ),
    );
  }
}
