import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:review_api/app_config.dart';
import 'package:review_api/review_api.dart';
import 'package:shelf/shelf.dart';
import 'package:test/test.dart';

void main() {
  late HttpServer upstream;
  late AppConfig config;
  late GetCommentList service;
  late List<Uri> upstreamRequests;
  late Map<String, Object?> commentPage;
  late int commentStatus;

  const comment = {
    'commentId': 42,
    'content': '第一条评论',
    'user': {'nickname': '听众'},
    'time': 1700000000123,
  };

  Request request(Map<String, String> query, {Map<String, String>? headers}) =>
      Request(
        'GET',
        Uri.http('localhost', '/comments', query),
        headers: headers,
      );

  setUp(() async {
    upstream = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    config = AppConfig(
      wyyApiBaseUrl: 'http://127.0.0.1:${upstream.port}',
      port: 0,
      username: '',
      password: '',
    );
    service = GetCommentList(config);
    upstreamRequests = [];
    commentPage = {
      'comments': [comment],
      'totalCount': 95,
      'hasMore': true,
    };
    commentStatus = 200;
    upstream.listen((incoming) async {
      upstreamRequests.add(incoming.uri);
      final response = incoming.response;
      response.headers.contentType = ContentType.json;
      if (incoming.uri.path == '/search') {
        final tracks = [
          {
            'id': 4,
            'name': '晴天',
            'artists': [
              {'name': '其他人'},
            ],
            'album': {'name': '另一张专辑'},
          },
          {
            'id': 8,
            'name': '晴天',
            'artists': [
              {'name': '周杰伦'},
            ],
            'album': {'name': '叶惠美'},
          },
        ];
        response.write(
          jsonEncode({
            'code': 200,
            'result': {'songs': tracks},
          }),
        );
      } else if (incoming.uri.path == '/comment/new') {
        response.statusCode = commentStatus;
        response.write(
          jsonEncode({'code': commentStatus, 'data': commentPage}),
        );
      } else {
        response.statusCode = 404;
      }
      await response.close();
    });
  });

  tearDown(() => upstream.close(force: true));

  test(
    'maps Primuse hot pagination to api-enhanced and forwards comments',
    () async {
      final result = await service.primuse(
        request({
          'title': '晴天',
          'artist': '周杰伦',
          'album': '叶惠美',
          'sort': 'hot',
          'page': '2',
          'limit': '35',
        }),
      );
      expect(result.statusCode, 200);
      expect(upstreamRequests.first.queryParameters['keywords'], '晴天/周杰伦');
      expect(upstreamRequests.last.path, '/comment/new');
      expect(upstreamRequests.last.queryParameters, {
        'type': '0',
        'id': '8',
        'sortType': '2',
        'pageNo': '2',
        'pageSize': '35',
      });
      expect(jsonDecode(await result.readAsString()), {
        'comments': [comment],
        'total': 95,
        'hasMore': true,
      });
    },
  );

  test(
    'serializes a timestamp cursor and forwards it on the next latest page',
    () async {
      final query = {'title': '晴天', 'artist': '周杰伦', 'sort': 'latest'};
      final first = await service.primuse(request(query));
      final firstPage =
          jsonDecode(await first.readAsString()) as Map<String, dynamic>;
      expect(firstPage['nextCursor'], '1700000000123');
      expect(firstPage['hasMore'], true);

      commentPage = {
        'comments': [comment],
        'cursor': 1700000000123,
        'hasMore': true,
      };
      final next = await service.primuse(
        request({
          ...query,
          'page': '2',
          'cursor': firstPage['nextCursor'] as String,
        }),
      );
      expect(upstreamRequests.last.queryParameters['sortType'], '3');
      expect(upstreamRequests.last.queryParameters['cursor'], '1700000000123');
      expect(jsonDecode(await next.readAsString()), {
        'comments': [comment],
        'hasMore': false,
      });
    },
  );

  test('keeps featured comments on the first hot page only', () async {
    commentPage['hotComments'] = [comment];
    final query = {'title': '晴天', 'artist': '周杰伦'};
    final first = await service.primuse(request(query));
    expect(jsonDecode(await first.readAsString())['hotComments'], [comment]);
    final next = await service.primuse(request({...query, 'page': '2'}));
    expect(
      jsonDecode(await next.readAsString()),
      isNot(contains('hotComments')),
    );
  });

  test(
    'returns an empty list for an artist mismatch and 502 on upstream failure',
    () async {
      final missing = await service.primuse(
        request({'title': '晴天', 'artist': '未匹配的艺人'}),
      );
      expect(jsonDecode(await missing.readAsString()), {
        'comments': [],
        'total': 0,
        'hasMore': false,
      });
      expect(upstreamRequests.map((uri) => uri.path), ['/search']);

      commentStatus = 503;
      final failed = await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦'}),
      );
      expect(failed.statusCode, 502);
    },
  );

  test(
    'accepts a Primuse Authorization header when authentication is enabled',
    () async {
      service = GetCommentList(
        AppConfig(
          wyyApiBaseUrl: config.wyyApiBaseUrl,
          port: 0,
          username: 'user',
          password: 'pass',
        ),
      );
      final params = {'title': '晴天'};
      expect((await service.primuse(request(params))).statusCode, 403);
      expect(upstreamRequests, isEmpty);

      final token = sha256.convert(
        utf8.encode('userpass${config.wyyApiBaseUrl}'),
      );
      final result = await service.primuse(
        request(params, headers: {'Authorization': 'Bearer $token'}),
      );
      expect(result.statusCode, 200);
      expect(
        upstreamRequests.last.queryParameters.containsKey('token'),
        isFalse,
      );
    },
  );
}
