import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../features.dart';
import '../theme.dart';

const staffWebBase = 'https://syncourse.pages.dev';

/// A staff-only shortcut from a public page to the admin row that owns it.
///
/// Hiding this link is a convenience, never the security boundary: every admin
/// write endpoint calls `assertStaff`, so a reader who types the URL still gets
/// a 403. `from` carries the public page back so the editor returns where they
/// were — the web consoles understand the same parameter.
///
/// The app has no native editor for these rows (the web console is the single
/// source of truth), so the action opens the exact web edit page in the browser.
class StaffEditLink extends StatelessWidget {
  const StaffEditLink({
    super.key,
    required this.href,
    this.label = 'Edit in admin',
  });

  /// Admin path with its query string, e.g.
  /// `/admin/courses/edit?slug=…&from=%2Fcourses%2F…`.
  final String href;
  final String label;

  @override
  Widget build(BuildContext context) {
    final features = FeatureScope.watch(context);
    if (!features.isStaff) return const SizedBox.shrink();
    return Align(
      alignment: Alignment.centerRight,
      child: TextButton.icon(
        onPressed: () => openAdminEdit(href),
        icon: const Icon(Icons.edit_outlined, size: 15),
        label: Text(label),
        style: TextButton.styleFrom(
          foregroundColor: AppColors.accent,
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          minimumSize: Size.zero,
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          textStyle:
              const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
        ),
      ),
    );
  }
}

Future<void> openAdminEdit(String href) async {
  final uri = Uri.tryParse('$staffWebBase$href');
  if (uri == null) return;
  await launchUrl(uri, mode: LaunchMode.externalApplication);
}

/// Build the admin deep link with the public page carried in `from`.
String adminEditHref(String path, {required String from}) {
  final separator = path.contains('?') ? '&' : '?';
  return '$path${separator}from=${Uri.encodeQueryComponent(from)}';
}
