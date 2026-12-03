import 'dart:io';
import 'package:review_api/app_config.dart';
import 'package:review_api/review_api.dart';
import 'package:review_api/song_lookup.dart';
import 'package:shelf_gzip/shelf_gzip.dart';
import 'package:shelf_plus/shelf_plus.dart';
import 'package:shelf/shelf_io.dart' show serve;

Future<void> main() async {
  final config = await AppConfig.load();
  print('🚀  Starting review API');
  // print('🔗  WYY API: ${config.wyyApiBaseUrl}');
  print('🌐  Port: ${config.port}');
  final app = Router().plus;

  app.use(gzipMiddleware);

  app.options('/<ignored|.*>', (Request request) {
    return Response.ok('');
  });
  final aliasFile = Platform.environment['SONG_ALIASES_FILE']?.trim() ?? '';
  final aliases = aliasFile.isEmpty
      ? const SongAliases.empty()
      : SongAliases.parse(await File(aliasFile).readAsString());
  final comments = GetCommentList(config, aliases: aliases);
  app.get('/', comments.init);
  app.get('/comments', comments.primuse);

  app.all('/<ignored|.*>', (Request request) {
    return Response.notFound('Page not found');
  });

  final server = await serve(app.call, InternetAddress.anyIPv4, config.port);
  print('🚀  Server listening on port ${server.port}');
}
