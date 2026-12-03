import 'dart:io';

class AppConfig {
  final String wyyApiBaseUrl;
  final int port;
  final String username;
  final String password;
  final bool mapCommentEmoji;

  AppConfig({
    required this.wyyApiBaseUrl,
    required this.port,
    required this.username,
    required this.password,
    this.mapCommentEmoji = true,
  });

  static const _defaultConfig = '''
[api]
wyy_api_base_url=http://127.0.0.1:3000
default_port=8383
username=admin
password=123456
''';

  static Future<AppConfig> load() async {
    await _ensureConfigFile();

    final fileConfig = await _readIni(File('config.conf'));

    final wyyApiBaseUrl = Platform.environment['WYY_API_BASE_URL'] ?? fileConfig['wyy_api_base_url'] ?? 'http://127.0.0.1:3000';

    final port = int.tryParse(Platform.environment['PORT'] ?? fileConfig['default_port'] ?? '8383') ?? 8383;

    final username = Platform.environment['API_USERNAME'] ?? fileConfig['username'] ?? '';

    final password = Platform.environment['API_PASSWORD'] ?? fileConfig['password'] ?? '';

    final mapEmoji = Platform.environment['REVIEW_API_MAP_EMOJI']
        ?.trim()
        .toLowerCase();

    return AppConfig(
      wyyApiBaseUrl: wyyApiBaseUrl,
      port: port,
      username: username,
      password: password,
      mapCommentEmoji: !const {'false', '0', 'off', 'no'}.contains(mapEmoji),
    );
  }

  static Future<void> _ensureConfigFile() async {
    final file = File('config.conf');

    if (await file.exists()) return;

    stdout.writeln('⚠️  config.conf not found, creating default config...');
    await file.writeAsString('${_defaultConfig.trim()}\n');
    stdout.writeln('✅ config.conf created');
  }

  static Future<Map<String, String>> _readIni(File file) async {
    final lines = await file.readAsLines();
    final Map<String, String> map = {};

    bool inApiSection = false;

    for (final line in lines) {
      final l = line.trim();

      if (l.isEmpty || l.startsWith(';') || l.startsWith('#')) continue;

      if (l.startsWith('[')) {
        inApiSection = l == '[api]';
        continue;
      }

      if (!inApiSection) continue;

      final index = l.indexOf('=');
      if (index == -1) continue;

      final key = l.substring(0, index).trim();
      final value = l.substring(index + 1).trim();
      map[key] = value;
    }

    return map;
  }
}
