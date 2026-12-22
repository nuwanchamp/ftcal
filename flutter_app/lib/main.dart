import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

const String _defaultAppUrl = String.fromEnvironment(
  'APP_URL',
  defaultValue: 'https://ais-pre-kwn54ro4cglgs4pyhtzpx5-969863712556.europe-west2.run.app',
);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Color(0xFF14171B),
      statusBarIconBrightness: Brightness.light,
      systemNavigationBarColor: Color(0xFF14171B),
      systemNavigationBarIconBrightness: Brightness.light,
    ),
  );

  // Initialize Firebase for project FTCAL (ftcal-c0f1f) once `flutterfire configure --project=ftcal-c0f1f`
  // generates lib/firebase_options.dart, then pass:
  // options: DefaultFirebaseOptions.currentPlatform
  try {
    await Firebase.initializeApp();
  } catch (e) {
    debugPrint('Firebase native config not yet generated for ftcal-c0f1f: $e');
  }

  runApp(const VectaFormApp());
}

class VectaFormApp extends StatelessWidget {
  const VectaFormApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Vecta Form',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF14171B),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFF3B82F6),
          surface: Color(0xFF14171B),
        ),
      ),
      home: const VectaFormShell(),
    );
  }
}

class VectaFormShell extends StatefulWidget {
  const VectaFormShell({super.key});

  @override
  State<VectaFormShell> createState() => _VectaFormShellState();
}

class _VectaFormShellState extends State<VectaFormShell> {
  late final WebViewController _controller;
  bool _isLoading = true;
  bool _hasError = false;
  late final Uri _appUri = Uri.parse(_defaultAppUrl);

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF14171B))
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageStarted: (_) {
            if (!mounted) return;
            setState(() {
              _isLoading = true;
              _hasError = false;
            });
          },
          onPageFinished: (_) {
            if (!mounted) return;
            setState(() => _isLoading = false);
          },
          onWebResourceError: (error) {
            if (!mounted || error.isForMainFrame != true) return;
            setState(() {
              _isLoading = false;
              _hasError = true;
            });
          },
          onNavigationRequest: (request) {
            final uri = Uri.tryParse(request.url);
            if (uri == null) return NavigationDecision.prevent;
            // Allow app origin and Google OAuth popups/flows in-app.
            final host = uri.host.toLowerCase();
            final isAllowed = host == _appUri.host.toLowerCase() ||
                host.endsWith('google.com') ||
                host.endsWith('googleapis.com') ||
                host.endsWith('firebaseapp.com') ||
                host.endsWith('googleusercontent.com');
            if (isAllowed) return NavigationDecision.navigate;
            launchUrl(uri, mode: LaunchMode.externalApplication);
            return NavigationDecision.prevent;
          },
        ),
      )
      ..loadRequest(_appUri);
  }

  Future<void> _handleBack() async {
    if (await _controller.canGoBack()) {
      await _controller.goBack();
    } else if (mounted) {
      await SystemNavigator.pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleBack();
      },
      child: Scaffold(
        body: SafeArea(
          child: Stack(
            children: [
              WebViewWidget(controller: _controller),
              if (_isLoading)
                const ColoredBox(
                  color: Color(0xFF14171B),
                  child: Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'VECTA FORM',
                          style: TextStyle(
                            color: Color(0xFF60A5FA),
                            fontSize: 20,
                            fontWeight: FontWeight.w700,
                            letterSpacing: 2.0,
                          ),
                        ),
                        SizedBox(height: 16),
                        SizedBox(
                          width: 28,
                          height: 28,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: Color(0xFF3B82F6),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (_hasError)
                ColoredBox(
                  color: const Color(0xFF14171B),
                  child: Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(
                            Icons.wifi_off_rounded,
                            size: 40,
                            color: Color(0xFF60A5FA),
                          ),
                          const SizedBox(height: 12),
                          const Text(
                            'Unable to reach Vecta Form',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 6),
                          const Text(
                            'Check your connection and retry.',
                            style: TextStyle(color: Color(0xFF9AA5B1)),
                          ),
                          const SizedBox(height: 18),
                          FilledButton(
                            onPressed: () => _controller.loadRequest(_appUri),
                            style: FilledButton.styleFrom(
                              backgroundColor: const Color(0xFF2563EB),
                              foregroundColor: Colors.white,
                            ),
                            child: const Text('Retry'),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
