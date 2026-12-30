import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

const _url = String.fromEnvironment('SUPABASE_URL');
const _anonKey = String.fromEnvironment('SUPABASE_ANON_KEY');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final configured = _url.startsWith('https://') && _anonKey.isNotEmpty;
  if (configured) {
    await Supabase.initialize(url: _url, anonKey: _anonKey);
  }
  runApp(PS5App(configured: configured));
}

class PS5App extends StatelessWidget {
  const PS5App({super.key, required this.configured});
  final bool configured;

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'PS-5 AutoPrepaid',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF176B45)),
          useMaterial3: true,
        ),
        home: configured ? const AuthGate() : const SetupScreen(),
      );
}

class SetupScreen extends StatelessWidget {
  const SetupScreen({super.key});
  @override
  Widget build(BuildContext context) => const Scaffold(
        body: Center(
          child: Padding(
            padding: EdgeInsets.all(24),
            child: Text(
              'Supabase is not configured. Run with --dart-define=SUPABASE_URL=… and --dart-define=SUPABASE_ANON_KEY=… . Use only the public anon/publishable key; never bundle a service-role or secret key.',
              textAlign: TextAlign.center,
            ),
          ),
        ),
      );
}

class AuthGate extends StatelessWidget {
  const AuthGate({super.key});
  @override
  Widget build(BuildContext context) => StreamBuilder<AuthState>(
        stream: Supabase.instance.client.auth.onAuthStateChange,
        builder: (context, snapshot) {
          final session = Supabase.instance.client.auth.currentSession;
          return session == null ? const SignInScreen() : const RoleHome();
        },
      );
}

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key});
  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final email = TextEditingController();
  final password = TextEditingController();
  bool busy = false;
  String? error;

  @override
  void dispose() {
    email.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> signIn() async {
    if (email.text.trim().isEmpty || password.text.isEmpty) {
      setState(() => error = 'Enter email and password.');
      return;
    }
    setState(() { busy = true; error = null; });
    try {
      await Supabase.instance.client.auth.signInWithPassword(
        email: email.text.trim(),
        password: password.text,
      );
    } on AuthException catch (e) {
      setState(() => error = e.message);
    } catch (_) {
      setState(() => error = 'Sign-in failed. Check connection and try again.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('PS-5 AutoPrepaid')),
        body: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                TextField(controller: email, keyboardType: TextInputType.emailAddress,
                    autofillHints: const [AutofillHints.username], decoration: const InputDecoration(labelText: 'Email')),
                const SizedBox(height: 12),
                TextField(controller: password, obscureText: true,
                    autofillHints: const [AutofillHints.password], decoration: const InputDecoration(labelText: 'Password')),
                const SizedBox(height: 20),
                if (error != null) Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                FilledButton(onPressed: busy ? null : signIn, child: Text(busy ? 'Signing in…' : 'Sign in')),
                const SizedBox(height: 8),
                const Text('Account registration and password recovery are not yet wired in this mobile starter.'),
              ]),
            ),
          ),
        ),
      );
}

class RoleHome extends StatefulWidget {
  const RoleHome({super.key});
  @override
  State<RoleHome> createState() => _RoleHomeState();
}

class _RoleHomeState extends State<RoleHome> {
  Future<String> loadRole() async {
    final user = Supabase.instance.client.auth.currentUser;
    if (user == null) throw const AuthException('Session expired. Sign in again.');
    final row = await Supabase.instance.client
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .isFilter('revoked_at', null)
        .maybeSingle();
    final role = row?['role'] as String?;
    if (!['admin', 'police', 'driver', 'passenger'].contains(role)) {
      throw const AuthException('No valid active role is assigned to this account.');
    }
    return role!;
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('PS-5 AutoPrepaid'), actions: [
          IconButton(
            tooltip: 'Sign out',
            onPressed: () => Supabase.instance.client.auth.signOut(),
            icon: const Icon(Icons.logout),
          ),
        ]),
        body: Center(
          child: FutureBuilder<String>(
            future: loadRole(),
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const CircularProgressIndicator();
              }
              if (snapshot.hasError) {
                return Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text('Access unavailable: ${snapshot.error}', textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    FilledButton.tonal(onPressed: () => setState(() {}), child: const Text('Retry')),
                  ]),
                );
              }
              final role = snapshot.data!;
              return Column(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.verified_user, size: 48),
                const SizedBox(height: 12),
                Text('Signed in as ${Supabase.instance.client.auth.currentUser?.email ?? "user"}'),
                const SizedBox(height: 8),
                Text('Active role: $role', style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 12),
                const Text('Mobile role-aware authentication foundation is connected. Operational ride, fare, OTP, payment and admin workflows are not implemented in this starter.'),
              ]);
            },
          ),
        ),
      );
}
