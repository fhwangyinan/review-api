import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:review_api/app_config.dart';
import 'package:review_api/comment_emoji.dart';
import 'package:review_api/https_utils.dart';
import 'package:review_api/model/songs_comment.dart';
import 'package:review_api/model/songs_wyy.dart';
import 'package:review_api/song_lookup.dart';
import 'package:shelf_plus/shelf_plus.dart';

Map<String, Object>? headers = {'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'x-powered-by': 'Amcfy music comment api server'};

/// Example:
/// http://127.0.0.1:8383/?song_name=晴天&singer_name=周杰伦&album_name=晴天
class GetCommentList {
  final AppConfig config;
  final _client = http.Client();
  late final _upstream = HttpsUtils(client: _client);
  late final SongLookup _songLookup;
  final _pendingPages = <Uri, Future<XResponse>>{};

  GetCommentList(
    this.config, {
    SongAliases aliases = const SongAliases.empty(),
  }) {
    _songLookup = SongLookup(config.wyyApiBaseUrl, _upstream, aliases: aliases);
  }

  void close() => _client.close();

  Future<Response> init(Request request) async {
    Map<String, dynamic> params = request.requestedUri.queryParameters;
    if (params.isEmpty) {
      return Response(400, body: 'params error');
    }
    if (params['song_name'] == null || params['song_name'] == '' || params['singer_name'] == null || params['singer_name'] == '') {
      return Response(400, body: 'params error');
    }
    final authError = authorizationError(request);
    if (authError != null) return Response(403, body: authError);
    String songName = formatName(params['song_name']);
    String singerName = formatName(params['singer_name'] ?? '');
    String albumName = formatName(params['album_name'] ?? '');

    final SongsWYY songInfo = await getSongInfo(songName, singerName, albumName);

    if (songInfo.songId > 0) {
      final List<SongsComment> commentList = await getSongComments(songInfo: songInfo);
      return Response(200, headers: headers, body: jsonEncode({"code": 200, "msg": "success", "body": commentList.map((e) => e.toJson()).toList()}));
    }

    return Response(200, headers: headers, body: '{"code": 200, "msg": "success", "body": []}');
  }

  Future<Response> primuse(Request request) async {
    final params = request.requestedUri.queryParameters;
    final authError = authorizationError(request, allowsBearer: true);
    if (authError != null) return jsonResponse(403, {'error': authError});

    final title = params['title']?.trim() ?? '';
    final artist = params['artist']?.trim() ?? '';
    final album = params['album']?.trim() ?? '';
    final duration = double.tryParse(params['duration'] ?? '');
    if (title.isEmpty) return jsonResponse(400, {'error': 'title is required'});

    final sort = params['sort'] ?? 'hot';
    final page = int.tryParse(params['page'] ?? '1') ?? 0;
    final limit = (int.tryParse(params['limit'] ?? '') ?? 20).clamp(1, 100);
    final cursor = params['cursor'];
    if ((sort != 'hot' && sort != 'latest') || page < 1) {
      return jsonResponse(400, {'error': 'Invalid sort or page'});
    }
    if (sort == 'latest' && page > 1 && (cursor == null || cursor.isEmpty)) {
      return jsonResponse(400, {'error': 'cursor is required after page 1'});
    }

    final SongQuery query = (
      title: title,
      artist: artist,
      album: album,
      duration: duration != null && duration.isFinite && duration > 0
          ? duration
          : null,
    );
    final scope = jsonEncode([
      title,
      artist,
      album,
      query.duration,
      sort,
      limit,
    ]);
    final pageCursor =
        page > 1 && cursor != null && cursor.startsWith(_cursorPrefix)
        ? _readCursor(cursor, scope, page, sort)
        : null;
    if (page > 1 &&
        cursor != null &&
        cursor.startsWith(_cursorPrefix) &&
        pageCursor == null) {
      return jsonResponse(400, {
        'error': 'Invalid cursor. Reload the first page.',
      });
    }

    final elapsed = Stopwatch()..start();
    try {
      var songId = pageCursor?.id ?? await _songLookup.find(query, elapsed: elapsed);
      if (songId == null) {
        return jsonResponse(200, {
          'comments': [],
          'total': 0,
          'hasMore': false,
        });
      }

      final base = config.wyyApiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
      final upstreamCursor = pageCursor?.upstream ?? cursor;
      var triedAlternative = false;
      late Map data;
      late List comments;
      Object? featured;
      while (true) {
        final url = Uri.parse('$base/comment/new').replace(
          queryParameters: {
            'type': '0',
            'id': songId.toString(),
            'sortType': sort == 'hot' ? '2' : '3',
            'pageNo': page.toString(),
            'pageSize': limit.toString(),
            if (sort == 'latest' && page > 1) 'cursor': upstreamCursor!,
          },
        );
        final response = await _fetchPage(url, elapsed);
        final body = response.body;
        final pageData = body is Map ? body['data'] : null;
        final pageComments = pageData is Map ? pageData['comments'] : null;
        final valid = response.code == 200 &&
            body is Map && body['code'] == 200 &&
            pageData is Map && pageComments is List;
        final featuredPage = pageData is Map ? pageData['hotComments'] : null;
        final total = pageData is Map
            ? int.tryParse(pageData['totalCount']?.toString() ?? '')
            : null;
        final empty = valid && pageComments.isEmpty &&
            !(featuredPage is List && featuredPage.isNotEmpty) && total == 0;
        final retryable = const {502, 503, 504}.contains(response.code) ||
            (response.code == 200 && !valid);
        if (!triedAlternative && page == 1 &&
            (empty || retryable) && elapsed.elapsed < commentRequestTimeout) {
          triedAlternative = true;
          try {
            final alternative = await _songLookup.find(
              query, emptySource: songId, elapsed: elapsed,
            );
            if (alternative != null) {
              songId = alternative;
              continue;
            }
          } on TimeoutException {
            return jsonResponse(504, {'error': 'Comment request deadline exceeded'});
          } on Exception {
            print('Comment lookup: source_recovery_unavailable');
          }
        }
        if (response.code == 504 || elapsed.elapsed >= commentRequestTimeout) {
          return jsonResponse(504, {'error': 'Comment request deadline exceeded'});
        }
        if (!valid) throw const FormatException('Unexpected /comment/new response');
        data = pageData;
        comments = pageComments;
        featured = featuredPage;
        break;
      }
      if (page == 1 && comments.isEmpty &&
          (sort != 'hot' || featured is! List || featured.isEmpty)) {
        print('Comment lookup: matched_no_comments id=$songId');
      }

      final lastComment = comments.lastOrNull;
      final nextUpstreamCursor =
          _nextTimestamp(data['cursor'], upstreamCursor) ??
          _nextTimestamp(
            lastComment is Map ? lastComment['time'] : null,
            upstreamCursor,
          );
      final hasMore =
          comments.isNotEmpty &&
          data['hasMore'] == true &&
          (sort == 'hot' || nextUpstreamCursor != null);

      return jsonResponse(200, {
        'comments': config.mapCommentEmoji
            ? mapCommentListEmoji(comments)
            : comments,
        if (sort == 'hot' && page == 1 && featured is List)
          'hotComments': config.mapCommentEmoji
              ? mapCommentListEmoji(featured)
              : featured,
        if (data['totalCount'] != null) 'total': data['totalCount'],
        'hasMore': hasMore,
        if (hasMore)
          'nextCursor': _writeCursor(
            songId!,
            sort == 'latest' ? nextUpstreamCursor : null,
            scope,
            page + 1,
          ),
      });
    } on TimeoutException {
      return jsonResponse(504, {'error': 'Comment request deadline exceeded'});
    } on Exception catch (error) {
      final reason = error is FormatException ? error.message : error.runtimeType;
      print('Comment request failed: $reason');
      return jsonResponse(502, {'error': 'api-enhanced request failed'});
    }
  }

  Future<XResponse> _fetchPage(Uri url, Stopwatch elapsed) {
    final remaining = commentRequestTimeout - elapsed.elapsed;
    if (remaining <= Duration.zero) {
      return Future.value(XResponse(code: 504));
    }
    final pending = _pendingPages.putIfAbsent(url, () async {
      try {
        const maximum = Duration(seconds: 5);
        return await _upstream.get(
          host: url.toString(),
          timeout: remaining < maximum ? remaining : maximum,
        );
      } finally {
        _pendingPages.remove(url);
      }
    });
    return pending.timeout(remaining, onTimeout: () => XResponse(code: 504));
  }

  static String? _nextTimestamp(Object? value, String? previous) {
    final timestamp = switch (value) {
      String text => text.trim(),
      int number => number.toString(),
      _ => null,
    };
    return timestamp != null &&
            (int.tryParse(timestamp) ?? 0) > 0 &&
            timestamp != previous
        ? timestamp
        : null;
  }

  static const _cursorPrefix = 'v1.';

  // Bind the upstream song and timestamp to the original query without relying
  // on the lookup cache. A public instance has no private cursor credentials.
  String _cursorSignature(String payload, String scope) => Hmac(
    sha256,
    utf8.encode(
      jsonEncode([
        'review-api cursor v1',
        config.username,
        config.password,
        config.wyyApiBaseUrl,
      ]),
    ),
  ).convert(utf8.encode('$payload.$scope')).toString();

  String _writeCursor(int id, String? upstream, String scope, int page) {
    final payload = base64Url.encode(
      utf8.encode(jsonEncode([id, upstream, page])),
    );
    return '$_cursorPrefix$payload.${_cursorSignature(payload, scope)}';
  }

  ({int id, String? upstream})? _readCursor(
    String cursor,
    String scope,
    int page,
    String sort,
  ) {
    if (cursor.length > 512) return null;
    final parts = cursor.split('.');
    if (parts.length != 3 || parts[2] != _cursorSignature(parts[1], scope)) {
      return null;
    }
    try {
      final fields = jsonDecode(utf8.decode(base64Url.decode(parts[1])));
      if (fields case [int id, String? timestamp, int nextPage]) {
        if (id > 0 &&
            nextPage == page &&
            (sort != 'latest' || _nextTimestamp(timestamp, null) != null)) {
          return (id: id, upstream: timestamp);
        }
      }
    } on FormatException {
      return null;
    }
    return null;
  }

  String? authorizationError(Request request, {bool allowsBearer = false}) {
    if (config.username.isEmpty && config.password.isEmpty) return null;
    var token = request.requestedUri.queryParameters['token'];
    final authorization = request.headers['authorization'];
    if (allowsBearer &&
        token == null &&
        authorization != null &&
        authorization.toLowerCase().startsWith('bearer ')) {
      token = authorization.substring(7).trim();
    }
    if (token == null) return 'missing token';

    final bytes = utf8.encode(
      '${config.username}${config.password}${config.wyyApiBaseUrl}',
    );
    return token == sha256.convert(bytes).toString() ? null : 'invalid token';
  }

  Response jsonResponse(int status, Map<String, Object?> body) =>
      Response(status, headers: headers, body: jsonEncode(body));

  // Fetch song comments
  Future<List<SongsComment>> getSongComments({required SongsWYY songInfo}) async {
    String url = '${config.wyyApiBaseUrl}/comment/music?id=${songInfo.songId}&limit=1';

    // print('Start fetching comments: $url');

    final repo1 = await _upstream.get(host: url);
    List<SongsComment> commentNewList = [];

    if (repo1.code == 200 && repo1.body['total'] > 0 && repo1.body['hotComments'] != null) {
      for (var item in repo1.body['hotComments']) {
        commentNewList.add(
          SongsComment(
            id: songInfo.songId.toString(),
            commentId: item['commentId'].toString(),
            nick: item['user']['nickname'] ?? '',
            avatarurl: item['user']['avatarUrl'],
            content: _commentContent(item['content'] ?? ''),
            praiseNum: item['likedCount'],
            createTime: item['time'] ~/ 1000,
            type: 2,
          ),
        );
      }

      for (var item in repo1.body['comments']) {
        commentNewList.add(
          SongsComment(
            id: songInfo.songId.toString(),
            commentId: item['commentId'].toString(),
            nick: item['user']['nickname'] ?? '',
            avatarurl: item['user']['avatarUrl'],
            content: _commentContent(item['content'] ?? ''),
            praiseNum: item['likedCount'],
            createTime: item['time'] ~/ 1000,
            type: 2,
          ),
        );
      }

      print('Comments fetched: ${commentNewList.length}');
      return commentNewList;
    }

    return [];
  }

  String _commentContent(String text) =>
      config.mapCommentEmoji ? mapCommentEmoji(text) : text;

  // Fetch song info from search API
  Future<SongsWYY> getSongInfo(String song, String artist, String album) async {
    String key = artist.isEmpty ? song : '$song/$artist';
    List<SongsWYY> songNewList = [];

    final base = config.wyyApiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
    final XResponse repo = await _upstream.get(host: '$base/search?keywords=${Uri.encodeComponent(key)}', header: {'Content-Type': 'application/json'});
    final body = repo.body;

    if (body is Map && body['code'] == 200) {
      final result = body['result'];
      final songs = result is Map ? result['songs'] : null;
      if (songs is List) {
        for (final song in songs.whereType<Map>()) {
          var songIdSong = song['id'];

          if (songIdSong is int && songIdSong > 0) {
            String songNameSongTemp = formatName(song['name'] ?? '');
            final songAlbum = song['album'];
            final albumNameSongTemp = formatName(songAlbum is Map ? songAlbum['name'] ?? '' : '');
            final songArtists = song['artists'];
            final singerNameSong = songArtists is List
                ? formatName(songArtists.whereType<Map>().map((artist) => artist['name']).whereType<String>().join('/'))
                : '';

            SongsWYY track = SongsWYY()
              ..name = songNameSongTemp
              ..songId = songIdSong
              ..album = albumNameSongTemp
              ..artist = singerNameSong;

            songNewList.add(track);

            // print('Found song: ${track.toJson()}');
          }
        }

        // Search results processed
        if (songNewList.isNotEmpty) {
          SongsWYY? songFullMatch;
          List<SongsWYY> songAndSinger = [];
          List<SongsWYY> songOnly = [];

          // Final selected result
          SongsWYY songFinlly = SongsWYY();

          for (var j = 0; j < songNewList.length; j++) {
            SongsWYY trackNew = songNewList[j];
            String songNameSong = trackNew.name;
            String singerNameSong = trackNew.artist;
            String albumNameSong = trackNew.album;

            // Exact match: song + artist + album
            if (songNameSong == song && singerNameSong == artist && albumNameSong == album) {
              songFullMatch = trackNew;
              break;
            }

            // Match: song + artist
            if (songNameSong == song && singerNameSong == artist) {
              songAndSinger.add(trackNew);
            }

            // Match: song only
            if (songNameSong == song && songAndSinger.isEmpty) {
              songOnly.add(trackNew);
            }
          }

          // Decide final result
          if (songFullMatch != null) {
            print('Using exact match result');
            songFinlly = songFullMatch;
          } else if (songAndSinger.isNotEmpty) {
            print('Using song + artist match');
            songFinlly = songAndSinger.first;
          } else if (songOnly.isNotEmpty) {
            print('Using song-only match');
            songFinlly = songOnly.first;
          } else {
            print('Fallback to first search result');
            songFinlly = songNewList.first;
          }

          if (songFinlly.songId > 0) {
            print('Final matched song: ${songFinlly.toJson()}');
            return songFinlly;
          }
        }
      }
    } else {
      print('Search request failed: ${repo.code}');
    }

    return SongsWYY();
  }

  // Normalize song / artist / album name for comparison
  String formatName(String inputName) {
    if (inputName == '') {
      return '';
    }
    return inputName.replaceAll('&', '/').replaceAll(';', '/').replaceAll('、', '/').replaceAll('\\', '/').replaceAll(',', '/').replaceAll('《', '').replaceAll('》', ' ').replaceAll(' ', '');
  }
}
