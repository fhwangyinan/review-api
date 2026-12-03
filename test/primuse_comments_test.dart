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
  late int detailStatus;
  late List<Map<String, Object?>> searchTracks;
  late List<Map<String, Object?>> cloudTracks;
  late List<Map<String, Object?>> radioTracks;
  late List<Map<String, Object?>> detailTracks;
  late Map<String, List<Map<String, Object?>>> tracksByKeyword;
  late List<Map<String, Object?>> catalogArtists;
  late List<Map<String, Object?>> artistAlbums;
  late List<Map<String, Object?>> artistTracks;
  late Map<int, List<Map<String, Object?>>> artistTracksById;
  late Map<int, int> artistStatuses;
  late List<Map<String, Object?>> artistSongTracks;
  late Map<int, List<Map<String, Object?>>> releaseTracks;
  late Map<int, Map<String, Object?>> releaseMetadata;
  late Map<int, int> commentTotals;
  late Set<int> upstreamConnections;
  late Map<int, int> commentPageStatuses;
  late Map<String, Duration> routeDelays;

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
    upstreamConnections = {};
    searchTracks = [
      track(4, '晴天', '其他人', album: '另一张专辑'),
      track(8, '晴天', '周杰伦', album: '叶惠美'),
    ];
    cloudTracks = [];
    radioTracks = [];
    detailTracks = [];
    tracksByKeyword = {};
    catalogArtists = [];
    artistAlbums = [];
    artistTracks = [];
    artistTracksById = {};
    artistStatuses = {};
    artistSongTracks = [];
    releaseTracks = {};
    releaseMetadata = {};
    commentTotals = {};
    commentPage = {
      'comments': [comment],
      'totalCount': 95,
      'hasMore': true,
    };
    commentStatus = 200;
    detailStatus = 200;
    commentPageStatuses = {};
    routeDelays = {};
    upstream.listen((incoming) async {
      upstreamRequests.add(incoming.uri);
      upstreamConnections.add(incoming.connectionInfo!.remotePort);
      final delay = routeDelays[incoming.uri.path];
      if (delay != null) await Future<void>.delayed(delay);
      final response = incoming.response;
      response.headers.contentType = ContentType.json;
      final params = incoming.uri.queryParameters;
      if (params['type'] == '100' || params['type'] == '10') {
        response.write(
          jsonEncode({
            'code': 200,
            'result': params['type'] == '100'
                ? {'artists': catalogArtists}
                : {'albums': []},
          }),
        );
      } else if (incoming.uri.path == '/search' ||
          incoming.uri.path == '/cloudsearch') {
        response.write(
          jsonEncode({
            'code': 200,
            'result': {
              'songs':
                  tracksByKeyword[params['keywords']] ??
                  switch (incoming.uri.path) {
                    '/search' => searchTracks,
                    _
                        when incoming.uri.queryParameters['keywords']!.contains(
                          '(Radio Edit)',
                        ) =>
                      radioTracks,
                    _ => cloudTracks,
                  },
            },
          }),
        );
      } else if (incoming.uri.path == '/song/detail') {
        final ids = incoming.uri.queryParameters['ids']!.split(',');
        response.statusCode = detailStatus;
        response.write(
          jsonEncode({
            'code': detailStatus,
            'songs': detailTracks
                .where((song) => ids.contains('${song['id']}'))
                .toList(),
          }),
        );
      } else if (incoming.uri.path == '/artist/album') {
        response.write(jsonEncode({'code': 200, 'hotAlbums': artistAlbums}));
      } else if (incoming.uri.path == '/artists') {
        final id = int.parse(params['id']!);
        response.statusCode = artistStatuses[id] ?? 200;
        response.write(
          jsonEncode({
            'code': response.statusCode,
            'hotSongs': artistTracksById[id] ?? artistTracks,
          }),
        );
      } else if (incoming.uri.path == '/artist/songs') {
        response.write(jsonEncode({'code': 200, 'songs': artistSongTracks}));
      } else if (incoming.uri.path == '/album') {
        final id = int.parse(params['id']!);
        response.write(
          jsonEncode({
            'code': 200,
            'songs': releaseTracks[id] ?? [],
            'album': ?releaseMetadata[id],
          }),
        );
      } else if (incoming.uri.path == '/comment/music') {
        response.write(jsonEncode({'code': 200, 'total': 2, ...commentPage}));
      } else if (incoming.uri.path == '/comment/new') {
        final id = int.parse(params['id']!);
        final status = params['pageSize'] == '1'
            ? commentStatus
            : commentPageStatuses[id] ?? commentStatus;
        response.statusCode = status;
        final total = commentTotals[int.parse(params['id']!)];
        response.write(
          jsonEncode({
            'code': status,
            'data': {
              ...commentPage,
              'totalCount': ?total,
              if (total == 0) 'comments': [],
            },
          }),
        );
      } else {
        response.statusCode = 404;
      }
      await response.close();
    });
  });

  tearDown(() async {
    service.close();
    await upstream.close(force: true);
  });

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
        'nextCursor': isA<String>(),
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
      expect(firstPage['nextCursor'], startsWith('v1.'));
      expect(firstPage['hasMore'], true);

      searchTracks = [track(9, '晴天', '周杰伦')];
      service.close();
      service = GetCommentList(config);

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
      final otherTrack = await service.primuse(
        request({
          ...query,
          'title': '别的歌',
          'page': '2',
          'cursor': firstPage['nextCursor'] as String,
        }),
      );
      expect(otherTrack.statusCode, 400);
    },
  );

  test('keeps featured comments on the first hot page only', () async {
    commentPage['hotComments'] = [comment];
    final query = {'title': '晴天', 'artist': '周杰伦'};
    final first = await service.primuse(request(query));
    final firstPage =
        jsonDecode(await first.readAsString()) as Map<String, dynamic>;
    expect(firstPage['hotComments'], [comment]);
    service.close();
    service = GetCommentList(config);
    searchTracks = [track(9, '晴天', '周杰伦')];
    final next = await service.primuse(
      request({
        ...query,
        'page': '2',
        'cursor': firstPage['nextCursor'] as String,
      }),
    );
    expect(upstreamRequests.last.queryParameters['id'], '8');
    expect(
      jsonDecode(await next.readAsString()),
      isNot(contains('hotComments')),
    );
  });

  test(
    'maps comment, featured comment and quoted reply emoji by default',
    () async {
      final replies = [
        {
          'content': '[抱抱你]',
          'user': {'nickname': '[红心]'},
        },
        {'content': null},
      ];
      commentPage['comments'] = [
        {...comment, 'content': '太好听了[超好听][笑哭了] [没收录]', 'beReplied': replies},
      ];
      commentPage['hotComments'] = [
        {...comment, 'content': '[红心][闪烁]'},
      ];

      final result = await service.primuse(
        request({'title': '晴天', 'artist': '周杰伦'}),
      );
      final page = jsonDecode(await result.readAsString()) as Map;
      final formatted = (page['comments'] as List).single as Map;
      expect(formatted['content'], '太好听了🎵😂 [没收录]');
      expect(formatted['beReplied'], [
        {
          'content': '🫂',
          'user': {'nickname': '[红心]'},
        },
        {'content': null},
      ]);
      expect((page['hotComments'] as List).single['content'], '❤️✨');
    },
  );

  test('keeps all comment emoji labels when mapping is disabled', () async {
    service.close();
    service = GetCommentList(
      AppConfig(
        wyyApiBaseUrl: config.wyyApiBaseUrl,
        port: 0,
        username: '',
        password: '',
        mapCommentEmoji: false,
      ),
    );
    commentPage['comments'] = [
      {
        ...comment,
        'content': '[红心][庆祝]',
        'beReplied': [
          {'content': '[很棒]'},
        ],
      },
    ];
    commentPage['hotComments'] = [
      {...comment, 'content': '[加油呀]'},
    ];

    final result = await service.primuse(
      request({'title': '晴天', 'artist': '周杰伦'}),
    );
    final page = jsonDecode(await result.readAsString()) as Map;
    expect(page['comments'], commentPage['comments']);
    expect(page['hotComments'], commentPage['hotComments']);
  });

  test('maps legacy comments and hot comments', () async {
    final legacyComment = {
      ...comment,
      'user': {'nickname': '听众', 'avatarUrl': 'https://example.com/avatar.png'},
      'likedCount': 10,
    };
    commentPage['comments'] = [
      {...legacyComment, 'content': '[EMO听歌]'},
    ];
    commentPage['hotComments'] = [
      {...legacyComment, 'content': '[单曲循环]'},
    ];

    final result = await service.init(
      Request(
        'GET',
        Uri.http('localhost', '/', {'song_name': '晴天', 'singer_name': '周杰伦'}),
      ),
    );
    final page = jsonDecode(await result.readAsString()) as Map;
    expect((page['body'] as List).map((item) => item['content']), [
      '🔂',
      '😔🎧',
    ]);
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
    'relaxes a misleading album version when artist, title and length agree',
    () async {
      const artist = 'Imagine Dragons';
      const title = 'Demons';
      const album = 'Night Visions (Live)';
      const studio = 19945735;
      const concert = 28283979;
      const acoustic = 28283984;
      searchTracks = [
        for (final (id, name, release, milliseconds) in [
          (studio, title, 'Night Visions (Deluxe)', 177562),
          (
            1979899886,
            title,
            'Night Visions (Expanded Edition / Super Deluxe)',
            177506,
          ),
          (1979921725, title, 'Night Visions (Expanded Edition)', 177506),
          (concert, title, 'Night Visions Live', 196160),
          (acoustic, '$title (Acoustic)', 'Night Visions Live', 187786),
          (1888809569, '$title (TELYKast Remix)', 'Remixes', 176128),
          (
            1979899903,
            '$title (Live From Red Rocks / 2014)',
            'Night Visions (Expanded Edition)',
            196160,
          ),
        ])
          {
            ...track(
              id,
              name,
              artist,
              album: release,
              durationMs: milliseconds,
            ),
            'ar': [
              {'id': 94779, 'name': artist},
            ],
            'cp': 7003,
          },
      ];
      detailTracks = searchTracks;
      catalogArtists = [
        {'id': 94779, 'name': artist},
      ];
      artistAlbums = [
        {'id': 2767412, 'name': 'Night Visions Live'},
      ];
      releaseTracks = {
        2767412: searchTracks
            .where((track) => track['id'] == concert || track['id'] == acoustic)
            .toList(),
      };
      artistTracks = [searchTracks.first];
      commentTotals = {
        studio: 78000,
        concert: 348,
        acoustic: 139,
        1888809569: 90000,
      };
      for (final (name, duration, id) in [
        (title, '177', studio),
        (title, '177.562', studio),
        (title, '196.16', concert),
        (title, '187.786', acoustic),
        (title, null, concert),
        ('$title (Live)', '177.562', null),
      ]) {
        upstreamRequests.clear();
        final response = await service.primuse(
          request({
            'title': name,
            'artist': artist,
            'album': album,
            'duration': ?duration,
          }),
        );
        final comments = upstreamRequests.where(
          (uri) => uri.path == '/comment/new',
        );
        if (id == null) {
          expect(jsonDecode(await response.readAsString()), noMatch);
          expect(comments, isEmpty);
        } else {
          expect(
            jsonDecode(await response.readAsString())['total'],
            commentTotals[id],
          );
          expect(comments.last.queryParameters['id'], '$id');
        }
      }
    },
  );

  test(
    'reads a live release classification from the upstream album details',
    () async {
      const artist = 'Artist';
      const album = 'Echoes in Concert';
      const releaseId = 961;
      final concert = track(
        962,
        'Echoes',
        artist,
        album: album,
        durationMs: 199000,
      );
      searchTracks = [concert];
      catalogArtists = [
        {'id': 19, 'name': artist},
      ];
      artistAlbums = [
        {'id': releaseId, 'name': album},
      ];
      releaseMetadata = {
        releaseId: {'id': releaseId, 'name': album, 'subType': '现场版'},
      };
      releaseTracks = {
        releaseId: [concert],
      };
      final response = await service.primuse(
        request({
          'title': 'Echoes (Live)',
          'artist': artist,
          'album': album,
          'duration': '199',
        }),
      );
      expect(jsonDecode(await response.readAsString())['comments'], [comment]);
      expect(upstreamRequests.last.queryParameters['id'], '962');
    },
  );

  group('shared name handling', () {
    for (final (input, actual, albumInput, albumActual) in [
      ('ｂｌｕｅ　ｍｏｏｎ', 'Blue Moon', 'ＦＩＲＳＴ', 'First'),
      ('サクラ', 'さくら', 'アルバム', 'あるばむ'),
      ('sakura', 'サクラ', 'arubamu', 'アルバム'),
      ('愛のメロディー', '爱のメロディー', '愛のアルバム', '爱のアルバム'),
    ]) {
      test('normalizes title and album $input', () async {
        searchTracks = [
          track(900, actual, 'Artist', album: albumActual, durationMs: 240120),
        ];
        final result = await service.primuse(
          request({
            'title': input,
            'artist': 'ARTIST',
            'album': albumInput,
            'duration': '240.12',
          }),
        );
        expect(jsonDecode(await result.readAsString())['comments'], [comment]);
        expect(upstreamRequests.last.queryParameters['id'], '900');
      });
    }

    test('reads scalar translations on titles artists and albums', () async {
      searchTracks = [
        {
          ...track(
            901,
            'Original Title',
            'Original Artist',
            durationMs: 240120,
          ),
          'trans': '歌曲译名',
          'ar': [
            {'id': 91, 'name': 'Original Artist', 'trans': '艺人译名'},
          ],
          'al': {'name': 'Original Album', 'trans': '专辑译名'},
        },
      ];
      final result = await service.primuse(
        request({
          'title': '歌曲译名',
          'artist': '艺人译名',
          'album': '专辑译名',
          'duration': '240.12',
        }),
      );
      expect(jsonDecode(await result.readAsString())['comments'], [comment]);
      expect(upstreamRequests.last.queryParameters['id'], '901');
      expect(
        upstreamRequests.where((uri) => uri.queryParameters['type'] == '100'),
        isEmpty,
      );
    });
  });

  group('artist alias identity', () {
    const original = {
      'id': 17313,
      'name': '西野カナ',
      'alias': ['Kana Nishino'],
      'trans': '西野加奈',
    };
    const twin = {
      'id': 122744165,
      'name': 'Other Kana',
      'alias': ['西野加奈'],
    };
    Map<String, Object?> song(
      int id,
      int artistId,
      String name, {
      String title = 'Story',
      int milliseconds = 240120,
    }) => {
      ...track(id, title, name, durationMs: milliseconds),
      'ar': [
        {'id': artistId, 'name': name},
      ],
    };
    Future<Response> lookup([Map<String, String> fields = const {}]) =>
        service.primuse(
          request({
            'title': 'Story',
            'artist': '西野加奈',
            'duration': '240.12',
            ...fields,
          }),
        );
    Future<void> expectSong(Response response, int id) async {
      expect(response.statusCode, 200);
      expect(jsonDecode(await response.readAsString())['comments'], [comment]);
      expect(upstreamRequests.last.queryParameters['id'], '$id');
    }

    setUp(() {
      searchTracks = [];
      catalogArtists = [original, twin];
    });

    test(
      'checks translated names before accepting a literal homonym',
      () async {
        catalogArtists = [
          {...twin, 'name': '西野加奈', 'musicSize': 5, 'albumSize': 4},
          {...original, 'musicSize': 672, 'albumSize': 76},
        ];
        artistTracksById[17313] = [song(26432340, 17313, '西野カナ')];
        artistTracksById[122744165] = [
          song(999, 122744165, '西野加奈', title: 'Other'),
        ];
        await expectSong(await lookup(), 26432340);
        expect(
          upstreamRequests
              .where((uri) => uri.path == '/artists')
              .map((uri) => uri.queryParameters['id']),
          ['17313'],
        );
      },
    );

    test('song evidence outweighs a much larger unrelated catalog', () async {
      catalogArtists = [
        original,
        {...twin, 'musicSize': 10000, 'albumSize': 100},
      ];
      searchTracks = [song(26432340, 17313, '西野カナ')];
      artistTracksById[17313] = searchTracks;
      await expectSong(await lookup(), 26432340);
      expect(
        upstreamRequests
            .where((uri) => uri.path == '/artists')
            .map((uri) => uri.queryParameters['id']),
        ['17313'],
      );
    });

    test(
      'recovers a romanized title with a translated artist and a literal homonym',
      () async {
        catalogArtists = [
          {...original, 'musicSize': 672, 'albumSize': 76},
          {...twin, 'name': '西野加奈', 'musicSize': 5, 'albumSize': 4},
        ];
        artistTracksById[17313] = [
          song(34478601, 17313, '西野カナ', title: 'トリセツ', milliseconds: 259013),
        ];
        await expectSong(
          await lookup({'title': 'torisetsu', 'duration': '259.013'}),
          34478601,
        );
        expect(
          upstreamRequests
              .where((uri) => uri.path == '/artists')
              .map((uri) => uri.queryParameters['id']),
          ['17313'],
        );
      },
    );

    test(
      'can confirm a unique title and artist ID when duration is absent',
      () async {
        artistTracksById[17313] = [song(1, 17313, '西野カナ')];
        artistTracksById[122744165] = [
          song(2, 122744165, 'Other Kana', title: 'Other'),
        ];
        await expectSong(
          await service.primuse(request({'title': 'Story', 'artist': '西野加奈'})),
          1,
        );
      },
    );

    test(
      'duration distinguishes candidates with the same song title',
      () async {
        searchTracks = [
          song(1, 17313, '西野カナ'),
          song(2, 122744165, 'Other Kana', milliseconds: 275000),
        ];
        artistTracksById[17313] = [searchTracks.first];
        await expectSong(await lookup(), 1);
      },
    );

    test(
      'probes ambiguous names in parallel and reuses the selected hot songs',
      () async {
        artistTracksById[17313] = [song(1, 17313, '西野カナ')];
        artistTracksById[122744165] = [
          song(2, 122744165, 'Other Kana', title: 'Other'),
        ];
        await expectSong(await lookup(), 1);
        expect(
          upstreamRequests.where((uri) => uri.path == '/artists'),
          hasLength(2),
        );
        expect(
          upstreamRequests.where((uri) => uri.path == '/artist/songs'),
          isEmpty,
        );
      },
    );

    test(
      'does not choose between two supported artists by comment popularity',
      () async {
        artistTracksById[17313] = [song(1, 17313, '西野カナ')];
        artistTracksById[122744165] = [song(2, 122744165, 'Other Kana')];
        commentTotals = {1: 1, 2: 999999};
        final response = await lookup();
        expect(jsonDecode(await response.readAsString()), noMatch);
        expect(
          upstreamRequests.where((uri) => uri.path == '/comment/new'),
          isEmpty,
        );
      },
    );

    test(
      'rejects conflicting search evidence without probing or popularity guesses',
      () async {
        searchTracks = [
          song(1, 17313, '西野カナ'),
          song(2, 122744165, 'Other Kana'),
        ];
        final response = await lookup();
        expect(jsonDecode(await response.readAsString()), noMatch);
        expect(
          upstreamRequests.where((uri) => uri.path == '/artists'),
          isEmpty,
        );
        expect(
          upstreamRequests.where((uri) => uri.path == '/comment/new'),
          isEmpty,
        );
      },
    );

    for (final (label, title, milliseconds, artistId) in [
      ('length alone', 'Different Song', 240120, 17313),
      ('a different cut', 'Story', 275000, 17313),
      ('a live version', 'Story (Live)', 240120, 17313),
      ('foreign artist credits', 'Story', 240120, 999),
    ]) {
      test('does not infer an identity from $label', () async {
        artistTracksById[17313] = [
          song(1, artistId, '西野カナ', title: title, milliseconds: milliseconds),
        ];
        final response = await lookup();
        expect(jsonDecode(await response.readAsString()), noMatch);
        expect(
          upstreamRequests.where((uri) => uri.path == '/comment/new'),
          isEmpty,
        );
      });
    }

    test(
      'an unavailable competing artist does not establish a unique identity',
      () async {
        artistTracksById[17313] = [song(1, 17313, '西野カナ')];
        artistStatuses[122744165] = 503;
        final response = await lookup();
        expect(response.statusCode, 502);
        expect(
          upstreamRequests.where((uri) => uri.path == '/comment/new'),
          isEmpty,
        );
      },
    );

    test('caps ambiguous artist probing', () async {
      catalogArtists = [
        for (var i = 1; i <= 4; i++)
          {
            'id': i,
            'name': 'Artist $i',
            'alias': ['西野加奈'],
          },
      ];
      final response = await lookup();
      expect(jsonDecode(await response.readAsString()), noMatch);
      expect(upstreamRequests.where((uri) => uri.path == '/artists'), isEmpty);
    });

    test(
      'deduplicates identical artist IDs before considering ambiguity',
      () async {
        catalogArtists = [original, original];
        artistTracksById[17313] = [song(1, 17313, '西野カナ')];
        await expectSong(await lookup(), 1);
        expect(
          upstreamRequests.where((uri) => uri.path == '/artists'),
          hasLength(1),
        );
      },
    );

    test(
      'caches candidate names but resolves each song independently',
      () async {
        searchTracks = [song(1, 17313, '西野カナ')];
        artistTracksById[17313] = searchTracks;
        await expectSong(await lookup(), 1);
        searchTracks = [song(2, 122744165, 'Other Kana', title: 'Second Song')];
        artistTracksById[122744165] = searchTracks;
        await expectSong(await lookup({'title': 'Second Song'}), 2);
        expect(
          upstreamRequests.where((uri) => uri.queryParameters['type'] == '100'),
          hasLength(1),
        );
      },
    );

    test('does not cache empty artist search results', () async {
      catalogArtists = [];
      final missing = await lookup();
      expect(jsonDecode(await missing.readAsString()), noMatch);
      catalogArtists = [original];
      artistTracksById[17313] = [song(1, 17313, '西野カナ')];
      await expectSong(await lookup(), 1);
      expect(
        upstreamRequests.where((uri) => uri.queryParameters['type'] == '100'),
        hasLength(2),
      );
    });

    test('does not invent an unlisted Chinese transliteration', () async {
      catalogArtists = [
        {'id': 17313, 'name': '西野カナ'},
      ];
      artistTracksById[17313] = [song(1, 17313, '西野カナ')];
      final response = await lookup();
      expect(jsonDecode(await response.readAsString()), noMatch);
      expect(upstreamRequests.where((uri) => uri.path == '/artists'), isEmpty);
    });
  });

  test('recovers Dong Feng Po from the verified artist song catalog', () async {
    searchTracks = [
      {
        ...track(5231708, '东风破', '刘芳', album: '金色大厅', durationMs: 315933),
        'ar': [
          {'id': 8359, 'name': '刘芳'},
        ],
      },
      {
        ...track(3343004015, '把坏天气当风景', '周杰伦♚', durationMs: 120000),
        'ar': [
          {'id': 122494823, 'name': '周杰伦♚'},
        ],
      },
    ];
    catalogArtists = [
      {'id': 60800058, 'name': '周杰倫', 'musicSize': 1, 'albumSize': 1},
      {'id': 6452, 'name': '周杰伦', 'musicSize': 591, 'albumSize': 46},
      {
        'id': 121573756,
        'name': 'Jay Chou',
        'alias': ['周杰倫'],
      },
    ];
    artistAlbums = [
      {'id': 18905, 'name': '叶惠美'},
    ];
    artistSongTracks = [
      {
        ...track(186018, '东风破', '周杰伦', album: '叶惠美', durationMs: 315018),
        'artists': [
          {'id': 6452, 'name': '周杰伦'},
        ],
      },
    ];
    commentTotals = {186018: 33986, 5231708: 90000};
    for (final (title, artist, duration) in [
      ('东风破', '周杰伦', null),
      ('东风破', '周杰伦', '315'),
      ('東風破', '周杰倫', '315.018'),
    ]) {
      upstreamRequests.clear();
      final response = await service.primuse(
        request({
          'title': title,
          'artist': artist,
          'album': '星座圣典',
          'duration': ?duration,
        }),
      );
      expect(jsonDecode(await response.readAsString())['total'], 33986);
      expect(upstreamRequests.last.queryParameters['id'], '186018');
      final catalog = upstreamRequests.singleWhere(
        (uri) => uri.path == '/artist/songs',
      );
      expect(catalog.queryParameters, {
        'id': '6452',
        'order': 'hot',
        'limit': '100',
        'offset': '0',
      });
    }

    artistSongTracks = [
      {
        ...artistSongTracks.single,
        'artists': [
          {'id': 999999, 'name': '周杰伦'},
        ],
      },
    ];
    upstreamRequests.clear();
    final wrongArtist = await service.primuse(
      request({
        'title': '东风破',
        'artist': '周杰伦',
        'album': '另一张合辑',
        'duration': '315',
      }),
    );
    expect(jsonDecode(await wrongArtist.readAsString()), noMatch);
    expect(
      upstreamRequests.where((uri) => uri.path == '/artist/songs'),
      hasLength(1),
    );
    expect(
      upstreamRequests.where((uri) => uri.path == '/comment/new'),
      isEmpty,
    );
  });

  test(
    'prefers a clear duration match when the album points to another cut',
    () async {
      const title = 'Signal';
      const artist = 'Artist';
      const album = 'Evening Sessions';
      searchTracks = [
        track(171, title, artist, album: 'First Record', durationMs: 200400),
        track(172, title, artist, album: album, durationMs: 206400),
      ];
      commentTotals = {171: 12, 172: 900};
      for (final (duration, id) in [('200', 171), ('206', 172)]) {
        final response = await service.primuse(
          request({
            'title': title,
            'artist': artist,
            'album': album,
            'duration': duration,
          }),
        );
        expect(
          jsonDecode(await response.readAsString())['total'],
          commentTotals[id],
        );
        expect(upstreamRequests.last.queryParameters['id'], '$id');
      }
    },
  );

  test(
    'matches Good Life at 4:15 when the album names the shorter single',
    () async {
      const title = 'Good Life';
      const artist = 'OneRepublic';
      const album = 'Good Life [Digital Single]';
      const single = 20200911;
      const tourEdition = 2112442283;
      const compilation = 26795032;
      const longCutCopy = 1842153767;
      searchTracks = [
        for (final (id, release, duration) in [
          (compilation, "Now That's What I Call Music! 39", 254120),
          (1362820905, 'Waking Up', 253080),
          (tourEdition, 'The Artificial Paradise Tour 中国巡演特别版', 255693),
          (longCutCopy, 'Rainy Day Chill', 255693),
          (40028277, 'Waking Up (Deluxe Version)', 252373),
          (single, album, 245000),
        ])
          {
            ...track(id, title, artist, album: release, durationMs: duration),
            'ar': [
              {'id': 98105, 'name': artist},
            ],
            'cp': 7003,
          },
      ];
      detailTracks = searchTracks;
      commentTotals = {
        single: 5732,
        tourEdition: 82,
        compilation: 24,
        longCutCopy: 3,
      };

      for (final (duration, expected) in [
        ('255', tourEdition),
        ('255.693', tourEdition),
        ('245', single),
      ]) {
        upstreamRequests.clear();
        final response = await service.primuse(
          request({
            'title': title,
            'artist': artist,
            'album': album,
            'duration': duration,
          }),
        );
        expect(
          jsonDecode(await response.readAsString())['total'],
          commentTotals[expected],
        );
        final commentIds = upstreamRequests
            .where((uri) => uri.path == '/comment/new')
            .map((uri) => uri.queryParameters['id']);
        expect(commentIds.last, '$expected');
        if (expected == tourEdition) {
          expect(commentIds, isNot(contains('$single')));
          expect(commentIds, isNot(contains('$compilation')));
        }
      }
    },
  );

  test(
    'reports no recording for I Like Me Better at 3:45 with unmatched edition metadata',
    () async {
      const title = 'I Like Me Better';
      const artist = 'LAUV';
      const album = 'The Opening Party Mix: Feel Good Vibes Vol. 2';
      searchTracks = [
        for (final (id, name, release, duration) in [
          (563999348, title, 'I met you when I was 18. (the playlist)', 197436),
          (479223413, title, title, 197436),
          (518077192, '$title (ZOOMZE Remix)', '$title (ZOOMZE Remix)', 229642),
          (
            554056805,
            '$title (Cibbs&Len.C Remix)',
            '$title (Cibbs&Len.C Remix)',
            225638,
          ),
        ])
          {
            ...track(id, name, artist, album: release, durationMs: duration),
            'ar': id == 554056805
                ? [
                    {'id': 12316462, 'name': 'Cibbs'},
                    {'id': 13795778, 'name': '十二Lenc'},
                    {'id': 0, 'name': 'Lauv'},
                  ]
                : [
                    {'id': 1057226, 'name': artist},
                  ],
            'cp': 1416512,
          },
      ];
      detailTracks = searchTracks;
      commentTotals = {
        563999348: 500,
        479223413: 32164,
        518077192: 100000,
        554056805: 100000,
      };
      for (final duration in ['225', '225.638']) {
        upstreamRequests.clear();
        final response = await service.primuse(
          request({
            'title': title,
            'artist': artist,
            'album': album,
            'duration': duration,
          }),
        );
        expect(jsonDecode(await response.readAsString()), noMatch);
        expect(
          upstreamRequests.where((uri) => uri.path == '/comment/new'),
          isEmpty,
        );
      }
      upstreamRequests.clear();
      final original = await service.primuse(
        request({
          'title': title,
          'artist': artist,
          'album': album,
          'duration': '197',
        }),
      );
      expect(jsonDecode(await original.readAsString())['total'], 32164);
      expect(upstreamRequests.last.queryParameters['id'], '479223413');
    },
  );

  test(
    'keeps recordings ambiguous when both groups match the reported length',
    () async {
      const title = 'Signal';
      const artist = 'Artist';
      const single = 'Signal [Digital Single]';
      searchTracks = [
        for (final (id, album, duration, position) in [
          (174, single, 245000, 1),
          (175, 'First Record', 255100, 4),
          (176, 'First Record', 255600, 9),
        ])
          {
            ...track(id, title, artist, album: album, durationMs: duration),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': 7003,
            'cd': '1',
            'no': position,
          },
      ];
      final response = await service.primuse(
        request({
          'title': title,
          'artist': artist,
          'album': single,
          'duration': '255',
        }),
      );
      expect(jsonDecode(await response.readAsString()), noMatch);
      expect(
        upstreamRequests.where((uri) => uri.path == '/comment/new'),
        isEmpty,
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

      // Matching the requested duration and the same credited artist allows a
      // different encode to compete on actual comment totals.
      detailTracks[0] = detail(duplicate, 75347675, 10, 26000000);
      commentTotals = {original: 4, duplicate: 90};
      service.close();
      service = GetCommentList(config);
      upstreamRequests.clear();
      final resolved = await service.primuse(
        request({...query, 'duration': '210'}),
      );
      expect(jsonDecode(await resolved.readAsString())['total'], 90);
      expect(upstreamRequests.last.queryParameters['id'], '$duplicate');

      // Conflicting track positions on the same album are stronger evidence.
      detailTracks[0] = {...detailTracks[0], 'cd': '1', 'no': 3};
      detailTracks[1] = {...detailTracks[1], 'cd': '1', 'no': 2};
      upstreamRequests.clear();
      final ambiguous = await service.primuse(
        request({...query, 'duration': '209.5'}),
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

  test(
    'uses the album or radio recording of Get Lucky based on duration',
    () async {
      const artist = 'Daft Punk';
      final albumVersion = track(
        26349642,
        'Get Lucky',
        artist,
        album: 'Random Access Memories',
        durationMs: 369684,
      );
      final compilation = track(
        1843891457,
        'Get Lucky',
        artist,
        album: 'Decade of Summer: The 10s',
        durationMs: 369684,
      );
      searchTracks = [
        track(
          27709474,
          'Get Lucky',
          artist,
          album: 'Absolute Music 73',
          durationMs: 248000,
        ),
        track(
          28936355,
          'Get Lucky',
          artist,
          album: 'NBA2K14',
          durationMs: 247026,
        ),
        albumVersion,
        compilation,
      ];
      cloudTracks = searchTracks;
      radioTracks = [
        track(
          420480815,
          'Get Lucky (Radio Edit)',
          artist,
          album: 'Sunny Songs',
          durationMs: 248476,
        ),
        track(
          26217522,
          'Get Lucky (Radio Edit)',
          artist,
          album: 'Get Lucky (Radio Edit)',
          durationMs: 248430,
        ),
      ];
      detailTracks = [
        for (final item in searchTracks)
          {...item, 'pop': item['id'] == 26349642 ? 100 : 25},
      ];
      catalogArtists = [
        {'id': 90513, 'name': artist},
      ];
      artistTracks = [albumVersion];
      final query = {'title': 'Get Lucky', 'artist': artist};
      for (final duration in [null, '369', '248']) {
        upstreamRequests.clear();
        final result = await service.primuse(
          request({...query, 'duration': ?duration}),
        );
        expect(jsonDecode(await result.readAsString())['comments'], [comment]);
        expect(
          upstreamRequests.last.queryParameters['id'],
          duration == '248' ? '26217522' : '26349642',
        );
      }
      expect(
        upstreamRequests.map((uri) => uri.queryParameters['keywords']),
        contains('Get Lucky (Radio Edit) Daft Punk'),
      );
    },
  );

  test(
    'rejects an explicitly different mix and recognizes common version labels',
    () async {
      searchTracks = [
        track(30, 'Blue Moon (Tokyo Remix)', 'Artist', durationMs: 200000),
        track(31, 'Blue Moon (Sped Up Version)', 'Artist', durationMs: 190000),
        track(32, 'Blue Moon (2011 Remaster)', 'Artist', durationMs: 200000),
      ];
      for (final title in [
        'Blue Moon (London Remix)',
        'Blue Moon (2024 Remaster)',
      ]) {
        final result = await service.primuse(
          request({'title': title, 'artist': 'Artist'}),
        );
        expect(jsonDecode(await result.readAsString()), noMatch);
      }
      await service.primuse(
        request({'title': 'Blue Moon (Sped Up)', 'artist': 'Artist'}),
      );
      expect(upstreamRequests.last.queryParameters['id'], '31');
    },
  );

  test(
    'can match a trailing guest credit and a featured artist list',
    () async {
      searchTracks = [
        {
          'id': 40,
          'name': 'Duet (feat. Guest)',
          'ar': [
            {'name': 'Artist'},
            {'name': 'Guest'},
          ],
          'dt': 200000,
        },
      ];
      await service.primuse(
        request({
          'title': 'Duet',
          'artist': 'Artist feat. Guest',
          'duration': '200',
        }),
      );
      expect(upstreamRequests.last.queryParameters['id'], '40');
    },
  );

  test(
    'matches collaboration credits written with display separators',
    () async {
      searchTracks = [
        track(
          1894219336,
          'Good Time',
          'Fox Stevenson',
          album: 'Good Time',
          durationMs: 203534,
        ),
        {
          ...track(
            17706562,
            'Good Time',
            'Owl City',
            album: 'Good Time',
            durationMs: 205933,
          ),
          'ar': [
            {'id': 40859, 'name': 'Owl City'},
            {'id': 50934, 'name': 'Carly Rae Jepsen'},
          ],
          'cp': 7001,
        },
      ];
      commentTotals = {1894219336: 300000, 17706562: 79949};
      for (final artist in [
        'Owl City • Carly Rae Jepsen',
        'Carly Rae Jepsen×Owl City',
        'Owl City ＆ Carly Rae Jepsen',
        'Owl City　feat.　Carly Rae Jepsen',
      ]) {
        final result = await service.primuse(
          request({
            'title': 'Good Time',
            'artist': artist,
            'album': 'Good Time',
            'duration': '205',
          }),
        );
        expect(
          jsonDecode(await result.readAsString())['total'],
          79949,
          reason: artist,
        );
        expect(upstreamRequests.last.queryParameters['id'], '17706562');
      }
    },
  );

  test(
    'keeps literal artist names with separators and rejects a matching fragment',
    () async {
      searchTracks = [
        track(60, 'Thunder', 'AC', durationMs: 200000),
        track(61, 'Thunder', 'AC/DC', durationMs: 200000),
        track(62, 'Thunder', 'Tyler', durationMs: 200000),
        track(63, 'Thunder', 'Tyler, The Creator', durationMs: 200000),
      ];
      for (final (artist, id) in [
        ('AC/DC', '61'),
        ('Tyler, The Creator', '63'),
      ]) {
        await service.primuse(
          request({'title': 'Thunder', 'artist': artist, 'duration': '200'}),
        );
        expect(upstreamRequests.last.queryParameters['id'], id);
      }
      searchTracks.removeWhere((song) => song['id'] == 61);
      final fragment = await service.primuse(
        request({'title': 'Thunder', 'artist': 'AC/DC', 'duration': '201'}),
      );
      expect(jsonDecode(await fragment.readAsString()), noMatch);
    },
  );

  test(
    'ranks a solo recording above a partial credit and separates rerecordings',
    () async {
      const title = 'I Knew You Were Trouble';
      const artist = 'Taylor Swift';
      const rerecording = 'Red (Taylor’s Version)';
      const original = 25648017;
      const reRecorded = 1891454316;
      const alternate = 485070405;
      Map<String, Object?> entry(
        int id,
        String name,
        String album,
        int durationMs,
        int rightsHolder, {
        bool partialCredit = false,
      }) => {
        ...track(id, name, artist, album: album, durationMs: durationMs),
        'ar': [
          {'id': 44266, 'name': artist},
          if (partialCredit) {'id': 1277771, 'name': 'Loreen Harris'},
        ],
        'cp': rightsHolder,
      };
      searchTracks = [
        entry(
          alternate,
          title,
          'We Are Never Ever Getting Back Together',
          219973,
          1416618,
          partialCredit: true,
        ),
        entry(original, '$title.', '$title.', 219720, 7003),
        entry(
          reRecorded,
          '$title (Taylor\'s Version)',
          rerecording,
          219762,
          7003,
        ),
      ];
      detailTracks = searchTracks;
      commentTotals = {alternate: 100000, original: 33000, reRecorded: 2300};
      for (final (name, album, id) in [
        (title, null, original),
        (title, rerecording, reRecorded),
        ("$title (Taylor's Version)", null, reRecorded),
      ]) {
        upstreamRequests.clear();
        final result = await service.primuse(
          request({
            'title': name,
            'artist': artist,
            'duration': '219',
            'album': ?album,
          }),
        );
        expect(
          jsonDecode(await result.readAsString())['total'],
          commentTotals[id],
        );
        final ids = upstreamRequests
            .where((uri) => uri.path == '/comment/new')
            .map((uri) => uri.queryParameters['id']);
        expect(ids, ['$id']);
      }
    },
  );

  test(
    'matches an explicit single and closely matching compilation copies without a duration',
    () async {
      const title = 'Rolling in the Deep';
      const artist = 'Adele';
      const single = 16435051;
      const studioAlbum = 2116996;
      const compilation = 26491557;
      const live = 23705298;
      const karaoke = 486958529;
      Map<String, Object?> entry(
        int id,
        String album,
        int durationMs,
        int rightsHolder,
        int popularity,
      ) => {
        ...track(id, title, artist, album: album, durationMs: durationMs),
        'ar': [
          {'id': 46487, 'name': artist},
          if (id == karaoke) {'id': 12750694, 'name': 'Karaoke Top Hit Crew'},
        ],
        'cp': rightsHolder,
        'pop': popularity,
      };
      searchTracks = [
        entry(compilation, "Now That's What I Call 30 Years", 228293, 0, 95),
        entry(live, "BBC Radio 1's Live Lounge Volume 6", 228000, 5003, 65),
        entry(karaoke, title, 227082, 1416618, 10),
        entry(single, title, 228093, 390012, 100),
        entry(studioAlbum, '21', 228093, 390012, 100),
      ];
      detailTracks = searchTracks;
      commentTotals = {
        single: 59700,
        studioAlbum: 4100,
        compilation: 30,
        live: 80000,
        karaoke: 90000,
      };
      for (final (album, duration, id) in [
        (null, null, single),
        ('$title (Explicit)', null, single),
        ('$title (Explicit)', '228', single),
        ('21', '228', single),
      ]) {
        upstreamRequests.clear();
        final result = await service.primuse(
          request({
            'title': title,
            'artist': artist,
            'album': ?album,
            'duration': ?duration,
          }),
        );
        expect(
          jsonDecode(await result.readAsString())['total'],
          commentTotals[id],
        );
        final ids = upstreamRequests
            .where((uri) => uri.path == '/comment/new')
            .map((uri) => uri.queryParameters['id']);
        expect(ids.last, '$id');
        expect(ids, isNot(anyOf(contains('$live'), contains('$karaoke'))));
        if (album == null) expect(ids, contains('$compilation'));
      }
    },
  );

  test(
    'allows an official single to omit an additional credited guest',
    () async {
      searchTracks = [
        {
          ...track(
            420480815,
            'Get Lucky (Radio Edit)',
            'Daft Punk',
            album: 'Sunny Songs',
            durationMs: 248476,
          ),
          'ar': [
            {'id': 69491, 'name': 'Nile Rodgers'},
            {'id': 90513, 'name': 'Daft Punk'},
            {'id': 41151, 'name': 'Pharrell Williams'},
          ],
          'cp': 7001,
        },
        {
          ...track(
            26217522,
            'Get Lucky (Radio Edit)',
            'Daft Punk',
            album: 'Get Lucky (Radio Edit)',
            durationMs: 248430,
          ),
          'ar': [
            {'id': 90513, 'name': 'Daft Punk'},
            {'id': 41151, 'name': 'Pharrell Williams'},
          ],
          'cp': 7001,
        },
      ];
      await service.primuse(
        request({
          'title': 'Get Lucky (Radio Edit)',
          'artist': 'Daft Punk、Pharrell Williams、Nile Rodgers',
          'album': 'Get Lucky (Radio Edit)',
          'duration': '248',
        }),
      );
      expect(upstreamRequests.last.queryParameters['id'], '26217522');
    },
  );

  test('requires independent evidence to relax an unfamiliar suffix', () async {
    const title = 'Silver Light';
    const album = 'After Hours';
    const artist = 'Artist';
    searchTracks = [
      track(80, title, artist, album: album, durationMs: 201000),
      track(
        81,
        '$title [Anniversary Session]',
        artist,
        album: album,
        durationMs: 201000,
      ),
    ];
    commentTotals = {80: 9, 81: 1000};

    for (final (name, release, length, id) in [
      ('$title [Archival Transfer]', album, '201', '80'),
      (title, '$album - Archive Pressing', '201', '80'),
      ('$title [Archival Transfer]', album, null, null),
      ('$title [Anniversary Session]', album, '201', '81'),
    ]) {
      upstreamRequests.clear();
      final response = await service.primuse(
        request({
          'title': name,
          'artist': artist,
          'album': release,
          'duration': ?length,
        }),
      );
      final ids = upstreamRequests
          .where((uri) => uri.path == '/comment/new')
          .map((uri) => uri.queryParameters['id']);
      if (id == null) {
        expect(jsonDecode(await response.readAsString()), noMatch);
        expect(ids, isEmpty);
      } else {
        expect(ids, [id]);
      }
    }
  });

  test(
    'keeps opposing content ratings and stacked recording tags distinct',
    () async {
      const title = 'Silver Light';
      const artist = 'Artist';
      const album = 'After Hours';
      const live = '$title (Live at Seoul)';
      searchTracks = [
        for (final (id, name) in [
          (82, '$title [Clean Edit]'),
          (83, '$title (Explicit Lyrics)'),
          (84, '$live [Clean]'),
          (85, '$live [Uncensored Version]'),
        ])
          {
            ...track(id, name, artist, album: album, durationMs: 201000),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': 7001,
          },
      ];
      commentTotals = {82: 4, 83: 500, 84: 2, 85: 800};
      for (final (name, release, id) in [
        (title, '$album (Clean Version)', '82'),
        (title, '$album (Explicit)', '83'),
        ('$live - Clean', album, '84'),
        ('$live [Explicit]', album, '85'),
      ]) {
        upstreamRequests.clear();
        await service.primuse(
          request({
            'title': name,
            'artist': artist,
            'album': release,
            'duration': '201',
          }),
        );
        expect(
          upstreamRequests
              .where((uri) => uri.path == '/comment/new')
              .map((uri) => uri.queryParameters['id']),
          [id],
        );
      }
    },
  );

  test(
    'normalizes version synonyms and chooses comments within that version',
    () async {
      const title = 'Silver Light';
      const artist = 'Artist';
      searchTracks = [
        for (final (id, label, album) in [
          (191, 'Acoustic', 'First Record'),
          (192, 'Unplugged', 'Acoustic Collection'),
          (193, '不插电', 'Unplugged Sessions'),
          (194, 'Tokyo Remix', 'Remixes'),
        ])
          {
            ...track(
              id,
              '$title ($label)',
              artist,
              album: album,
              durationMs: 201000,
            ),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': 7003,
          },
      ];
      commentTotals = {191: 4, 192: 30, 193: 2, 194: 10000};
      for (final label in [
        'Acoustic',
        'Unplugged',
        '不插电',
        'アコースティック',
        '어쿠스틱',
      ]) {
        upstreamRequests.clear();
        final response = await service.primuse(
          request({
            'title': '$title ($label)',
            'artist': artist,
            'duration': '201',
          }),
        );
        expect(
          jsonDecode(await response.readAsString())['total'],
          30,
          reason: label,
        );
        expect(upstreamRequests.last.queryParameters['id'], '192');
        expect(
          upstreamRequests
              .where((uri) => uri.path == '/comment/new')
              .map((uri) => uri.queryParameters['id']),
          isNot(contains('194')),
        );
      }
    },
  );

  test(
    'does not join conflicting recordings through a copy with missing rights',
    () async {
      const title = 'Blue Moon';
      const artist = 'Artist';
      searchTracks = [
        for (final (id, album, rights, popularity) in [
          (86, 'Compilation', 0, 100),
          (87, 'First Album', 7001, 70),
          (88, 'Second Album', 7002, 70),
        ])
          {
            ...track(id, title, artist, album: album, durationMs: 201000),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': rights,
            'pop': popularity,
          },
      ];
      final response = await service.primuse(
        request({'title': title, 'artist': artist}),
      );
      expect(jsonDecode(await response.readAsString()), noMatch);
      expect(
        upstreamRequests.where((uri) => uri.path == '/comment/new'),
        isEmpty,
      );
    },
  );

  test(
    'uses an exact qualified release over a different qualified release',
    () async {
      const title = 'Silver Light';
      const artist = 'Artist';
      const release = 'After Hours [Archive Transfer]';
      searchTracks = [
        for (final (id, album) in [
          (93, release),
          (94, 'After Hours [Original Take]'),
          (95, 'After Hours'),
        ])
          {
            ...track(id, title, artist, album: album, durationMs: 201000),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': 7001,
          },
      ];
      commentTotals = {93: 9, 94: 1000, 95: 1};
      final response = await service.primuse(
        request({
          'title': title,
          'artist': artist,
          'album': release,
          'duration': '201',
        }),
      );
      expect(jsonDecode(await response.readAsString())['total'], 9);
      final ids = upstreamRequests
          .where((uri) => uri.path == '/comment/new')
          .map((uri) => uri.queryParameters['id']);
      expect(ids, isNot(contains('94')));
      expect(ids.last, '93');
    },
  );

  test(
    'reserves detail slots for distinct recordings before additional copies',
    () async {
      const title = 'Orbit';
      const artist = 'Artist';
      const wantedId = 90;
      final otherCopies = [
        for (var id = 100; id < 130; id++)
          {
            ...track(
              id,
              title,
              artist,
              album: 'Compilation $id',
              durationMs: 210000,
            ),
            'ar': [
              {'id': 4, 'name': artist},
            ],
            'cp': 7001,
          },
      ];
      final alternateTitle = track(
        wantedId,
        'Alternate Title',
        artist,
        album: 'First Record',
        durationMs: 200000,
      );
      searchTracks = [...otherCopies, alternateTitle];
      detailTracks = [
        {
          ...alternateTitle,
          'alia': [title],
        },
      ];
      final response = await service.primuse(
        request({
          'title': title,
          'artist': artist,
          'album': 'First Record',
          'duration': '200',
        }),
      );
      expect(jsonDecode(await response.readAsString())['comments'], [comment]);
      final details = upstreamRequests.firstWhere(
        (uri) => uri.path == '/song/detail',
      );
      expect(details.queryParameters['ids']!.split(','), contains('$wantedId'));
      expect(upstreamRequests.last.queryParameters['id'], '$wantedId');
    },
  );

  test(
    'checks another detail batch and reports an unavailable detail upstream',
    () async {
      searchTracks = [
        for (var id = 1; id <= 12; id++) track(id, 'Wanted', 'Other artist'),
        track(13, 'Hidden title', 'Hidden artist'),
      ];
      detailTracks = [
        {
          'id': 13,
          'name': 'Hidden title',
          'alia': ['Wanted'],
          'ar': [
            {
              'name': 'Hidden artist',
              'alias': ['Wanted artist'],
            },
          ],
        },
      ];
      final query = {'title': 'Wanted', 'artist': 'Wanted artist'};
      final result = await service.primuse(request(query));
      expect(jsonDecode(await result.readAsString())['comments'], [comment]);
      final batches = upstreamRequests
          .where((uri) => uri.path == '/song/detail')
          .toList();
      expect(batches, hasLength(2));
      expect(batches.last.queryParameters['ids'], '13');

      detailStatus = 503;
      final failed = await service.primuse(
        request({...query, 'duration': '201'}),
      );
      expect(failed.statusCode, 502);
    },
  );

  test(
    'matches duplicate lossy encodings when no lossless track is available',
    () async {
      Map<String, Object?> entry(int id, int popularity) => {
        'id': id,
        'name': 'Duplicate',
        'ar': [
          {'id': 2, 'name': 'Artist'},
        ],
        'al': {'name': 'Album'},
        'dt': 200000,
        'pop': popularity,
        'h': {'size': 8000000, 'vd': -79100},
        'm': {'size': 4500000, 'vd': -79200},
      };
      searchTracks = [
        track(50, 'Duplicate', 'Artist', album: 'Album', durationMs: 200000),
        track(51, 'Duplicate', 'Artist', album: 'Album', durationMs: 200000),
      ];
      detailTracks = [entry(50, 60), entry(51, 50)];
      await service.primuse(
        request({
          'title': 'Duplicate',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(upstreamRequests.last.queryParameters['id'], '50');
    },
  );

  test(
    'prefers the established album entry across near-identical catalog masters',
    () async {
      const title = 'Over My Head (Cable Car)';
      const artist = 'The Fray';
      const album = 'How To Save A Life';
      final original = track(
        19558633,
        title,
        artist,
        album: album,
        durationMs: 236000,
      );
      final reissue = track(
        1298861810,
        title,
        artist,
        album: album,
        durationMs: 236332,
      );
      final collection = track(
        438803489,
        title,
        artist,
        album: 'Through the Years: The Best of The Fray',
        durationMs: 236000,
      );
      searchTracks = [reissue, collection, original];
      Map<String, Object?> editions(
        Map<String, Object?> song,
        int albumId,
        String disc,
        int number,
        int popularity,
        int fileSize,
      ) => {
        ...song,
        'ar': [
          {'id': 101985, 'name': artist},
        ],
        'al': {'id': albumId, 'name': (song['album']! as Map)['name']},
        'cd': disc,
        'no': number,
        'cp': 7001,
        'pop': popularity,
        'h': {'size': fileSize, 'vd': -31600},
        'sq': {'size': fileSize * 3},
      };
      detailTracks = [
        editions(reissue, 1800999, '01', 2, 10, 9456370),
        editions(collection, 34861858, '1', 1, 10, 9458608),
        editions(original, 1800985, '1', 2, 30, 9458608),
      ];
      for (final release in [null, album]) {
        upstreamRequests.clear();
        final result = await service.primuse(
          request({
            'title': title,
            'artist': artist,
            'album': ?release,
            'duration': '236',
          }),
        );
        expect(jsonDecode(await result.readAsString())['comments'], [comment]);
        expect(upstreamRequests.last.queryParameters['id'], '19558633');
      }

      for (final differentEdition in [
        {'no': 3},
        {'cp': 1234},
        {'dt': 242000},
      ]) {
        detailTracks[0] = {
          ...detailTracks[0],
          'dt': 236332,
          'no': 2,
          'cp': 7001,
          ...differentEdition,
        };
        service.close();
        service = GetCommentList(config);
        final result = await service.primuse(
          request({'title': title, 'artist': artist, 'album': album}),
        );
        expect(jsonDecode(await result.readAsString()), noMatch);
      }
    },
  );

  test(
    'shares concurrent lookups and comment pages over a reusable connection',
    () async {
      searchTracks = [
        track(10, '说好不哭', '周杰伦', album: '周杰伦作品', durationMs: 222000),
      ];
      final query = {
        'title': '說好不哭',
        'artist': '周杰倫',
        'album': '周杰倫作品',
        'duration': '222',
      };
      final responses = await Future.wait(
        List.generate(8, (_) => service.primuse(request(query))),
      );
      expect(
        responses.map((response) => response.statusCode),
        everyElement(200),
      );
      expect(upstreamRequests.map((uri) => uri.path), [
        '/search',
        '/comment/new',
      ]);
      expect(upstreamConnections, hasLength(1));
    },
  );

  test(
    'recovers a confirmed empty first source and pins pagination to the alternative',
    () async {
      Map<String, Object?> source(int id) => {
        ...track(id, 'Skyfall', 'Artist', album: 'Album', durationMs: 200000),
        'ar': [
          {'id': 4, 'name': 'Artist'},
        ],
        'cp': 7001,
      };
      searchTracks = [source(250)];
      cloudTracks = [source(251)];
      detailTracks = [...searchTracks, ...cloudTracks];
      commentTotals = {250: 0, 251: 25};
      final query = {
        'title': 'Skyfall',
        'artist': 'Artist',
        'album': 'Album',
        'duration': '200',
      };
      final responses = await Future.wait(
        List.generate(8, (_) => service.primuse(request(query))),
      );
      final body = jsonDecode(await responses.first.readAsString());
      for (final response in responses.skip(1)) {
        expect(jsonDecode(await response.readAsString())['total'], 25);
      }
      expect(body['total'], 25);
      expect(upstreamRequests.last.queryParameters['id'], '251');
      final searches = upstreamRequests
          .where((uri) => uri.path == '/search')
          .length;
      searchTracks = [];
      await service.primuse(
        request({
          ...query,
          'page': '2',
          'cursor': body['nextCursor'] as String,
        }),
      );
      expect(upstreamRequests.last.queryParameters['id'], '251');
      expect(
        upstreamRequests.where((uri) => uri.path == '/search'),
        hasLength(searches),
      );
      await service.primuse(request(query));
      expect(upstreamRequests.last.queryParameters['id'], '251');
      expect(
        upstreamRequests.where((uri) => uri.path == '/search'),
        hasLength(searches),
      );
    },
  );

  test(
    'continues probing trusted duplicates after three confirmed empty sources',
    () async {
      searchTracks = [
        for (var id = 260; id < 266; id++)
          {
            ...track(
              id,
              'Skyfall',
              'Artist',
              album: 'Album',
              durationMs: 200000,
            ),
            'ar': [
              {'id': 4, 'name': 'Artist'},
            ],
            'cp': 7001,
          },
      ];
      detailTracks = searchTracks;
      commentTotals = {260: 0, 261: 0, 262: 0, 263: 25, 264: 70, 265: 0};
      final result = await service.primuse(
        request({
          'title': 'Skyfall',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(jsonDecode(await result.readAsString())['total'], 70);
      expect(upstreamRequests.last.queryParameters['id'], '264');
      expect(
        upstreamRequests.where(
          (uri) =>
              uri.path == '/comment/new' &&
              uri.queryParameters['pageSize'] == '1',
        ),
        hasLength(6),
      );
    },
  );

  test(
    'keeps a zero-comment studio recording separate from a popular live version',
    () async {
      searchTracks = [
        {
          ...track(
            270,
            'Skyfall',
            'Artist',
            album: 'Album',
            durationMs: 200000,
          ),
          'ar': [
            {'id': 4, 'name': 'Artist'},
          ],
          'cp': 7001,
        },
      ];
      cloudTracks = [
        {
          ...track(
            271,
            'Skyfall (Live)',
            'Artist',
            album: 'Live at London',
            durationMs: 200000,
          ),
          'ar': [
            {'id': 4, 'name': 'Artist'},
          ],
          'cp': 7001,
        },
      ];
      detailTracks = [...searchTracks, ...cloudTracks];
      commentTotals = {270: 0, 271: 100000};
      final result = await service.primuse(
        request({
          'title': 'Skyfall',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(jsonDecode(await result.readAsString()), noMatch);
      expect(
        upstreamRequests
            .where((uri) => uri.path == '/comment/new')
            .map((uri) => uri.queryParameters['id']),
        isNot(contains('271')),
      );
    },
  );

  test(
    'matches a short title typo only with a matching artist and length',
    () async {
      searchTracks = [track(280, 'Skyfall', 'Artist', durationMs: 200000)];
      for (final (artist, length, accepted) in [
        ('Artist', '200', true),
        ('Other Artist', '200', false),
        ('Artist', '220', false),
        ('Artist', null, false),
      ]) {
        upstreamRequests.clear();
        final result = await service.primuse(
          request({'title': 'Skyfal', 'artist': artist, 'duration': ?length}),
        );
        final body = jsonDecode(await result.readAsString());
        expect(
          body['comments'],
          accepted ? [comment] : [],
          reason: '$artist $length',
        );
      }
    },
  );

  test(
    'selects a clearly length-matched recording without requiring an album',
    () async {
      searchTracks = [
        track(290, 'Skyfall', 'Artist', album: 'First', durationMs: 200000),
        track(291, 'Skyfall', 'Artist', album: 'Second', durationMs: 202100),
      ];
      commentTotals = {290: 12, 291: 10000};
      final result = await service.primuse(
        request({'title': 'Skyfall', 'artist': 'Artist', 'duration': '200'}),
      );
      expect(jsonDecode(await result.readAsString())['total'], 12);
      expect(upstreamRequests.last.queryParameters['id'], '290');
    },
  );

  test(
    'compares multiple recording tags independently of their order',
    () async {
      searchTracks = [
        {
          ...track(
            300,
            'Skyfall (Acoustic) (Live)',
            'Artist',
            album: 'Live at London',
            durationMs: 200000,
          ),
          'ar': [
            {'id': 4, 'name': 'Artist'},
          ],
          'cp': 7001,
        },
        {
          ...track(
            301,
            'Skyfall (Live) (Unplugged)',
            'Artist',
            album: 'Live at London',
            durationMs: 200000,
          ),
          'ar': [
            {'id': 4, 'name': 'Artist'},
          ],
          'cp': 7001,
        },
        {
          ...track(
            302,
            'Skyfall (Live)',
            'Artist',
            album: 'Live at London',
            durationMs: 200000,
          ),
          'ar': [
            {'id': 4, 'name': 'Artist'},
          ],
          'cp': 7001,
        },
      ];
      commentTotals = {300: 9, 301: 40, 302: 10000};
      for (final title in [
        'Skyfall (Live) (Acoustic)',
        'Skyfall (Unplugged) (Live)',
        'Skyfall (Acoustic Live)',
        'Skyfall (Live Unplugged)',
      ]) {
        final result = await service.primuse(
          request({'title': title, 'artist': 'Artist', 'duration': '200'}),
        );
        expect(jsonDecode(await result.readAsString())['total'], 40);
        expect(upstreamRequests.last.queryParameters['id'], '301');
      }
    },
  );

  test(
    'prefers an exact title with missing duration over a different fuzzy title',
    () async {
      searchTracks = [
        track(310, 'Skyfall', 'Artist', album: 'Album'),
        track(311, 'Skyfail', 'Artist', album: 'Album', durationMs: 200000),
      ];
      commentTotals = {310: 50, 311: 10000};
      for (final album in ['Album', '']) {
        final response = await service.primuse(
          request({
            'title': 'Skyfall',
            'artist': 'Artist',
            'album': album,
            'duration': '200',
          }),
        );
        expect(jsonDecode(await response.readAsString())['total'], 50);
        expect(upstreamRequests.last.queryParameters['id'], '310');
      }
    },
  );

  test(
    'rejects an additional remix attribute when a live recording was requested',
    () async {
      searchTracks = [
        track(
          312,
          'Skyfall (Tokyo Remix) (Live)',
          'Artist',
          album: 'Album',
          durationMs: 200000,
        ),
      ];
      final response = await service.primuse(
        request({
          'title': 'Skyfall (Live)',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(jsonDecode(await response.readAsString()), noMatch);
      expect(
        upstreamRequests.where((uri) => uri.path == '/comment/new'),
        isEmpty,
      );
    },
  );

  test(
    'keeps live and remaster years independent when their label order changes',
    () async {
      searchTracks = [
        track(
          313,
          'Skyfall (2026 Remaster) (Live at London 2014)',
          'Artist',
          album: 'Album',
          durationMs: 200000,
        ),
      ];
      for (final title in [
        'Skyfall (Live at London 2014) (2026 Remaster)',
        'Skyfall (2026 Remaster) (Live at London 2014)',
      ]) {
        final response = await service.primuse(
          request({
            'title': title,
            'artist': 'Artist',
            'album': 'Album',
            'duration': '200',
          }),
        );
        expect(jsonDecode(await response.readAsString())['comments'], [
          comment,
        ]);
        expect(upstreamRequests.last.queryParameters['id'], '313');
      }
      final different = await service.primuse(
        request({
          'title': 'Skyfall (Live at London 2013) (2026 Remaster)',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(jsonDecode(await different.readAsString()), noMatch);
    },
  );

  test('combines recording attributes from the title and album', () async {
    searchTracks = [
      {
        ...track(
          314,
          'Skyfall',
          'Artist',
          album: 'Album (Live) (Acoustic)',
          durationMs: 200000,
        ),
        'ar': [
          {'id': 4, 'name': 'Artist'},
        ],
      },
    ];
    final response = await service.primuse(
      request({
        'title': 'Skyfall (Acoustic) (Live)',
        'artist': 'Artist',
        'album': 'Album (Live) (Acoustic)',
        'duration': '200',
      }),
    );
    expect(jsonDecode(await response.readAsString())['comments'], [comment]);
    expect(upstreamRequests.last.queryParameters['id'], '314');
  });

  test(
    'recovers a failed comment page with a healthy source and keeps its cursor',
    () async {
      searchTracks = [
        for (final id in [320, 321])
          {
            ...track(
              id,
              'Skyfall',
              'Artist',
              album: 'Album',
              durationMs: 200000,
            ),
            'ar': [
              {'id': 4, 'name': 'Artist'},
            ],
            'cp': 7001,
          },
      ];
      detailTracks = searchTracks;
      commentTotals = {320: 100, 321: 90};
      commentPageStatuses = {320: 503};
      final query = {
        'title': 'Skyfall',
        'artist': 'Artist',
        'album': 'Album',
        'duration': '200',
      };
      final response = await service.primuse(request(query));
      final body = jsonDecode(await response.readAsString());
      expect(response.statusCode, 200);
      expect(body['total'], 90);
      expect(upstreamRequests.last.queryParameters['id'], '321');
      final lookups = upstreamRequests
          .where((uri) => uri.path == '/search')
          .length;
      commentPageStatuses[321] = 503;
      final failedPage = await service.primuse(
        request({
          ...query,
          'page': '2',
          'cursor': body['nextCursor'] as String,
        }),
      );
      expect(failedPage.statusCode, 502);
      expect(upstreamRequests.last.queryParameters['id'], '321');
      expect(
        upstreamRequests.where((uri) => uri.path == '/search'),
        hasLength(lookups),
      );
    },
  );

  test(
    'shares one deadline across lookup, failed comment page and recovery',
    () async {
      searchTracks = [
        track(330, 'Skyfall', 'Artist', album: 'Album', durationMs: 200000),
      ];
      commentStatus = 503;
      routeDelays = {
        '/search': const Duration(milliseconds: 1200),
        '/comment/new': const Duration(milliseconds: 4300),
      };
      final elapsed = Stopwatch()..start();
      final response = await service.primuse(
        request({
          'title': 'Skyfall',
          'artist': 'Artist',
          'album': 'Album',
          'duration': '200',
        }),
      );
      expect(response.statusCode, 504);
      expect(elapsed.elapsed, lessThan(const Duration(milliseconds: 7500)));
      expect(
        upstreamRequests.where((uri) => uri.path == '/search'),
        hasLength(2),
      );
    },
  );

  test(
    'accepts bilingual and parenthetical artist credits without picking a cover',
    () async {
      searchTracks = [
        track(1298092683, '不是因为天气晴朗才爱你', '理想混蛋Bestards', durationMs: 240753),
        track(1372806543, '不是因为天气晴朗才爱你', '丁芙妮', durationMs: 239544),
        track(1941624856, '소나기', '曺薇娟', album: 'MY', durationMs: 187586),
        track(1941624838, 'Drive', '曺薇娟', album: 'MY', durationMs: 201613),
      ];
      for (final (title, artist, duration, id) in [
        ('不是因为天气晴朗才爱你', '理想混蛋', '240', '1298092683'),
        ('소나기', '曺薇娟 (MIYEON)', '187', '1941624856'),
        ('Drive', '曺薇娟 (MIYEON)', '201', '1941624838'),
      ]) {
        await service.primuse(
          request({'title': title, 'artist': artist, 'duration': duration}),
        );
        expect(upstreamRequests.last.queryParameters['id'], id);
      }
    },
  );

  test(
    'preserves the raw Japanese title when searching without its bracketed artist credit',
    () async {
      searchTracks = [];
      tracksByKeyword = {
        'ス・リ・ル': [
          track(
            739986,
            'ス・リ・ル',
            'Hey! Say! JUMP',
            album: 'SUPER DELICATE',
            durationMs: 206077,
          ),
        ],
      };
      await service.primuse(
        request({
          'title': 'ス・リ・ル [Hey! Say! BEST]',
          'artist': 'Hey!Say!JUMP',
          'album': 'SUPER DELICATE',
          'duration': '206',
        }),
      );
      expect(
        upstreamRequests.first.queryParameters['keywords'],
        'ス・リ・ル [Hey! Say! BEST] Hey!Say!JUMP',
      );
      expect(upstreamRequests.last.queryParameters['id'], '739986');
    },
  );

  test(
    'recovers an original from the identified artist album instead of a misleading upload',
    () async {
      final clip = {
        'id': 3359847162,
        'name': '兰亭序',
        'ar': [
          {'id': 0, 'name': '周杰伦.'},
        ],
        'al': {'name': '孤独本是常态'},
        'dt': 50432,
      };
      searchTracks = [clip];
      detailTracks = searchTracks;
      catalogArtists = [
        {'id': 51128649, 'name': '周杰伦.'},
        {
          'id': 6452,
          'name': '周杰伦',
          'alias': ['Jay Chou'],
        },
      ];
      artistAlbums = [
        {'id': 18877, 'name': '魔杰座'},
      ];
      releaseTracks = {
        18877: [
          {
            'id': 185701,
            'name': '兰亭序',
            'ar': [
              {'id': 6452, 'name': '周杰伦'},
            ],
            'dt': 253960,
          },
        ],
      };
      final result = await service.primuse(
        request({'title': '兰亭序', 'artist': '周杰伦', 'album': '魔杰座'}),
      );
      expect(jsonDecode(await result.readAsString())['comments'], [comment]);
      expect(
        upstreamRequests
            .singleWhere((uri) => uri.path == '/artist/album')
            .queryParameters['id'],
        '6452',
      );
      expect(upstreamRequests.last.queryParameters['id'], '185701');
    },
  );

  test(
    'probes nearby versions and skips a principal entry with zero comments',
    () async {
      Map<String, Object?> edition(
        int id,
        int duration,
        int popularity, {
        String title = 'Viva La Vida',
      }) => {
        'id': id,
        'name': title,
        'ar': [
          {'id': 89365, 'name': 'Coldplay'},
        ],
        'al': {'name': 'Viva La Vida or Death and All His Friends'},
        'dt': duration,
        'pop': popularity,
        'cp': 7002,
      };
      searchTracks = [
        edition(17177209, 242373, 100),
        edition(3986017, 242373, 80),
        edition(340043, 238900, 100),
        edition(3985869, 242000, 100, title: 'Viva La Vida (Live)'),
      ];
      detailTracks = searchTracks;
      commentTotals = {
        17177209: 0,
        3986017: 125883,
        340043: 600000,
        3985869: 500000,
      };
      final result = await service.primuse(
        request({
          'title': 'Viva la Vida',
          'artist': 'Coldplay',
          'album': 'Viva La Vida or Death and All His Friends',
          'duration': '242',
        }),
      );
      expect(jsonDecode(await result.readAsString())['total'], 125883);
      final probes = upstreamRequests.where(
        (uri) =>
            uri.path == '/comment/new' &&
            uri.queryParameters['pageSize'] == '1',
      );
      expect(
        probes.map((uri) => uri.queryParameters['id']),
        unorderedEquals(['17177209', '3986017']),
      );
      expect(upstreamRequests.last.queryParameters['id'], '3986017');
    },
  );

  test(
    'scores duration before popularity for two studio cuts of the same song',
    () async {
      searchTracks = [
        track(
          30064351,
          'Immortals',
          'Fall Out Boy',
          album: 'Big Hero 6 (Original Score)',
          durationMs: 195026,
        ),
        track(
          30070918,
          'Immortals',
          'Fall Out Boy',
          album: 'American Beauty / American Psycho',
          durationMs: 189451,
        ),
      ];
      commentTotals = {30064351: 39602, 30070918: 5266};
      for (final (duration, id) in [('189', '30070918'), ('195', '30064351')]) {
        upstreamRequests.clear();
        await service.primuse(
          request({
            'title': 'Immortals',
            'artist': 'Fall Out Boy',
            'duration': duration,
          }),
        );
        expect(
          upstreamRequests
              .where((uri) => uri.path == '/comment/new')
              .single
              .queryParameters['id'],
          id,
        );
      }
    },
  );

  test(
    'keeps the studio cut when a radio edit has nearly the same duration',
    () async {
      Map<String, Object?> edition(
        int id,
        String title,
        String album,
        int duration,
        int popularity, {
        bool translated = false,
      }) => {
        ...track(id, title, 'Coldplay', album: album, durationMs: duration),
        'ar': [
          {'id': 89365, 'name': 'Coldplay'},
        ],
        'cd': '1',
        'no': 7,
        'cp': 7002,
        'pop': popularity,
        if (translated) 'tns': ['生命万岁'],
      };
      const album = 'Viva La Vida or Death and All His Friends';
      searchTracks = [
        edition(17177209, 'Viva La Vida', album, 242373, 75),
        edition(
          22459466,
          'Viva La Vida',
          "Viva la Vida / Prospekt's March (Prospekt's March Edition)",
          241426,
          80,
        ),
        edition(3986017, 'Viva La Vida', album, 242373, 100, translated: true),
        edition(
          24603558,
          'Viva La Vida (Radio Edit)',
          "Now That's What I Call The 00's",
          242373,
          25,
        ),
        edition(
          24998528,
          'Viva La Vida (Radio Edit)',
          "Now That's What I Call Music! 71",
          243000,
          25,
        ),
      ];
      detailTracks = searchTracks;
      commentTotals = {
        17177209: 590,
        22459466: 1149,
        3986017: 125883,
        24603558: 5,
        24998528: 50,
      };

      for (final localAlbum in ['Viva la Vida (生命万岁)', null]) {
        upstreamRequests.clear();
        final response = await service.primuse(
          request({
            'title': 'Viva la Vida',
            'artist': 'Coldplay',
            'duration': '241',
            'album': ?localAlbum,
          }),
        );
        expect(jsonDecode(await response.readAsString())['total'], 125883);
        final ids = upstreamRequests
            .where((uri) => uri.path == '/comment/new')
            .map((uri) => uri.queryParameters['id']);
        expect(ids.last, '3986017');
        expect(ids, isNot(contains('24603558')));
        expect(ids, isNot(contains('24998528')));
      }

      upstreamRequests.clear();
      await service.primuse(
        request({
          'title': 'Viva la Vida (Radio Edit)',
          'artist': 'Coldplay',
          'duration': '243',
        }),
      );
      expect(upstreamRequests.last.queryParameters['id'], '24998528');
    },
  );
}
