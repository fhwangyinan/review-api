import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:review_api/app_config.dart';
import 'package:review_api/review_api.dart';
import 'package:review_api/song_lookup.dart';
import 'package:shelf/shelf.dart';
import 'package:test/test.dart';

void main() {
  late HttpServer upstream;
  late AppConfig config;
  late GetCommentList service;
  late List<Uri> upstreamRequests;
  late Map<String, Object?> commentPage;
  late int commentStatus;
  late List<Map<String, Object?>> searchTracks;
  late List<Map<String, Object?>> cloudTracks;
  late List<Map<String, Object?>> detailTracks;

  const comment = {
    'commentId': 42,
    'content': '第一条评论',
    'user': {'nickname': '听众'},
    'time': 1700000000123,
  };
  const noMatch = {'comments': [], 'total': 0, 'hasMore': false};

  Map<String, Object?> track(
    int id,
    String title,
    String artist, {
    String? album,
    int? durationMs,
  }) => {
    'id': id,
    'name': title,
    'artists': [
      {'name': artist},
    ],
    if (album != null) 'album': {'name': album},
    'duration': ?durationMs,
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
    searchTracks = [
      track(4, '晴天', '其他人', album: '另一张专辑'),
      track(8, '晴天', '周杰伦', album: '叶惠美'),
    ];
    cloudTracks = [];
    detailTracks = [];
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
      if (incoming.uri.path == '/search' ||
          incoming.uri.path == '/cloudsearch') {
        response.write(
          jsonEncode({
            'code': 200,
            'result': {
              'songs': incoming.uri.path == '/search'
                  ? searchTracks
                  : cloudTracks,
            },
          }),
        );
      } else if (incoming.uri.path == '/song/detail') {
        final ids = incoming.uri.queryParameters['ids']!.split(',');
        response.write(
          jsonEncode({
            'code': 200,
            'songs': detailTracks
                .where((song) => ids.contains('${song['id']}'))
                .toList(),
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
      expect(upstreamRequests.first.queryParameters['keywords'], '晴天 周杰伦');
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

      searchTracks = [track(9, '晴天', '周杰伦')];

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
      expect(upstreamRequests.last.queryParameters['id'], '8');
      expect(
        upstreamRequests.where((uri) => uri.path == '/search'),
        hasLength(1),
      );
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
      expect(jsonDecode(await missing.readAsString()), noMatch);
      expect(upstreamRequests.map((uri) => uri.path), contains('/cloudsearch'));
      expect(
        upstreamRequests.map((uri) => uri.path),
        isNot(contains('/comment/new')),
      );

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
      final params = {'title': '晴天', 'artist': '周杰伦'};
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

  test(
    'matches traditional titles and artists while preserving search text',
    () async {
      searchTracks = [track(10, '说好不哭', '周杰伦')];
      final result = await service.primuse(
        request({'title': '說好不哭', 'artist': '周杰倫'}),
      );
      expect(upstreamRequests.first.queryParameters['keywords'], '說好不哭 周杰倫');
      expect(upstreamRequests.last.queryParameters['id'], '10');
      expect(jsonDecode(await result.readAsString())['comments'], [comment]);
    },
  );

  test('folds English case, punctuation and fullwidth characters', () async {
    searchTracks = [track(11, 'Blue Moon', 'IU')];
    await service.primuse(request({'title': 'Ｂｌｕｅ　Ｍｏｏｎ', 'artist': 'I.U.'}));
    expect(
      upstreamRequests.first.queryParameters['keywords'],
      'Ｂｌｕｅ　Ｍｏｏｎ I.U.',
    );
    expect(upstreamRequests.last.queryParameters['id'], '11');
  });

  test(
    'reads Japanese title and Korean artist aliases after a cloud search',
    () async {
      searchTracks = [];
      cloudTracks = [
        track(12, '夜に駆ける', '요아소비'),
        track(13, 'Yoru ni Kakeru', '同名艺人'),
      ];
      detailTracks = [
        {
          'id': 12,
          'name': '夜に駆ける',
          'alia': ['Yoru ni Kakeru'],
          'tns': ['向夜晚奔去'],
          'ar': [
            {
              'name': '요아소비',
              'alias': ['YOASOBI'],
            },
          ],
        },
      ];
      for (final title in ['Yoru ni Kakeru', '向夜晚奔去']) {
        upstreamRequests.clear();
        await service.primuse(request({'title': title, 'artist': 'YOASOBI'}));
        expect(upstreamRequests.first.path, '/search');
        final detail = upstreamRequests.singleWhere(
          (uri) => uri.path == '/song/detail',
        );
        expect(
          detail.queryParameters['ids']!.split(','),
          unorderedEquals(['12', '13']),
        );
        expect(upstreamRequests.last.queryParameters['id'], '12');
      }
    },
  );

  test(
    'uses Japanese kana and Korean romanization as fallback evidence',
    () async {
      searchTracks = [track(14, 'サクラ', '宇多田ヒカル'), track(15, '서울', 'IU')];
      await service.primuse(request({'title': 'sakura', 'artist': '宇多田ヒカル'}));
      expect(upstreamRequests.last.queryParameters['id'], '14');
      await service.primuse(request({'title': 'Seoul', 'artist': 'IU'}));
      expect(upstreamRequests.last.queryParameters['id'], '15');
    },
  );

  test(
    'separates studio and live versions in titles and album names',
    () async {
      searchTracks = [
        track(16, '晴天 現場版', '周杰伦'),
        track(17, '晴天', '周杰伦', album: 'Live at Taipei'),
        track(18, '晴天', '周杰伦', album: '叶惠美'),
      ];
      await service.primuse(request({'title': '晴天', 'artist': '周杰伦'}));
      expect(upstreamRequests.last.queryParameters['id'], '18');
      await service.primuse(request({'title': '晴天（现场版）', 'artist': '周杰伦'}));
      expect(upstreamRequests.last.queryParameters['id'], '16');
      await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦', 'album': 'Live at Taipei'}),
      );
      expect(upstreamRequests.last.queryParameters['id'], '17');
    },
  );

  test(
    'requires enough metadata to choose among same-title recordings',
    () async {
      final differentArtists = await service.primuse(request({'title': '晴天'}));
      expect(jsonDecode(await differentArtists.readAsString()), noMatch);
      searchTracks = [
        track(19, '晴天', '周杰伦', durationMs: 192000),
        track(20, '晴天', '周杰伦', durationMs: 204000),
      ];
      final sameArtist = await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦'}),
      );
      expect(jsonDecode(await sameArtist.readAsString()), noMatch);
      expect(
        upstreamRequests.map((uri) => uri.path),
        isNot(contains('/comment/new')),
      );
      await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦', 'duration': '204.5'}),
      );
      expect(upstreamRequests.last.queryParameters['id'], '20');
      final differentLength = await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦', 'duration': '280'}),
      );
      expect(jsonDecode(await differentLength.readAsString()), noMatch);
    },
  );

  test(
    'distinguishes named live venues even with only one search result',
    () async {
      searchTracks = [
        track(22, 'Blue Moon (Live at London)', 'IU'),
        track(23, 'Blue Moon (Live at Tokyo)', 'IU'),
      ];
      await service.primuse(
        request({'title': 'Blue Moon (Live in Tokyo)', 'artist': 'IU'}),
      );
      expect(upstreamRequests.last.queryParameters['id'], '23');

      searchTracks.removeLast();
      upstreamRequests.clear();
      final missing = await service.primuse(
        request({'title': 'Blue Moon (Live at Tokyo)', 'artist': 'IU'}),
      );
      expect(jsonDecode(await missing.readAsString()), noMatch);
      expect(
        upstreamRequests.map((uri) => uri.path),
        isNot(contains('/comment/new')),
      );
    },
  );

  test(
    'prefers the more popular catalog entry for the same recording',
    () async {
      const original = 30284665;
      const duplicate = 1342488068;
      searchTracks = [
        track(
          duplicate,
          'Greek Tragedy',
          'The Wombats',
          album: 'Glitterbug',
          durationMs: 209557,
        ),
        track(
          original,
          'Greek Tragedy',
          'The Wombats',
          album: 'Glitterbug',
          durationMs: 209557,
        ),
        track(
          39224418,
          'Greek Tragedy (Bastille Remix)',
          'The Wombats',
          album: 'Glitterbug',
          durationMs: 234106,
        ),
      ];
      Map<String, Object?> detail(
        int id,
        int albumId,
        int popularity,
        int losslessSize,
      ) => {
        'id': id,
        'name': 'Greek Tragedy',
        'ar': [
          {'id': 102415, 'name': 'The Wombats'},
        ],
        'al': {'id': albumId, 'name': 'Glitterbug'},
        'dt': 209557,
        'pop': popularity,
        'h': {'size': 8385350, 'vd': -79168},
        'sq': {'size': losslessSize},
      };
      detailTracks = [
        detail(duplicate, 75347675, 10, 26591338),
        detail(original, 3098066, 90, 26591338),
      ];
      final query = {
        'title': 'Greek Tragedy',
        'artist': 'The Wombats',
        'album': 'Glitterbug',
        'duration': '209',
      };
      final result = await service.primuse(request(query));
      expect(jsonDecode(await result.readAsString())['comments'], [comment]);
      expect(upstreamRequests.last.queryParameters['id'], '$original');

      // The same duration and tags alone do not establish the same recording.
      detailTracks[0] = detail(duplicate, 75347675, 10, 26000000);
      upstreamRequests.clear();
      final ambiguous = await service.primuse(
        request({...query, 'duration': '210'}),
      );
      expect(jsonDecode(await ambiguous.readAsString()), noMatch);
      expect(
        upstreamRequests.map((uri) => uri.path),
        isNot(contains('/comment/new')),
      );
    },
  );

  test(
    'looks up a configured song ID when upstream search misses an alias',
    () async {
      service = GetCommentList(
        config,
        aliases: SongAliases.parse('''
      {"21":{"titles":["晴空"],"artists":["Jay"],"albums":["On a Clear Day"]}}
    '''),
      );
      searchTracks = [];
      detailTracks = [track(21, '晴天', '周杰伦', album: '叶惠美')];
      await service.primuse(
        request({'title': '晴空', 'artist': 'Jay', 'album': 'On a Clear Day'}),
      );
      final detail = upstreamRequests.singleWhere(
        (uri) => uri.path == '/song/detail',
      );
      expect(detail.queryParameters['ids'], '21');
      expect(upstreamRequests.last.queryParameters['id'], '21');
    },
  );
}
