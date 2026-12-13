import 'package:flutter/material.dart';

import 'pages/hosted/hosted_app.dart';

// The upstream local UI is no longer reachable, but its source remains in the
// repository while hosted feature coverage is completed. These lazy, unused
// symbols keep those legacy libraries analyzable without initializing them or
// linking their startup path into the release bundle.
@Deprecated('The local application runtime has been removed')
final dynamic appStateKey = GlobalKey();
@Deprecated('The local application runtime has been removed')
final dynamic pageNavigationFrameworkKey = GlobalKey();
@Deprecated('The local application runtime has been removed')
const allowDebugFlags = false;
@Deprecated('The local application runtime has been removed')
const allowDangerousDebugFlags = false;

Widget buildRootApp() => const HostedApp();

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(buildRootApp());
}
