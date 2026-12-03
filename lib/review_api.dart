import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:review_api/app_config.dart';
import 'package:review_api/https_utils.dart';
import 'package:review_api/model/songs_comment.dart';
import 'package:review_api/model/songs_wyy.dart';
import 'package:shelf_plus/shelf_plus.dart';

Map<String, Object>? headers = {'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'x-powered-by': 'Amcfy music comment api server'};

/// Example:
/// http://127.0.0.1:8383/?song_name=晴天&singer_name=周杰伦&album_name=晴天
class GetCommentList {
  final AppConfig config;
  GetCommentList(this.config);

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

    final title = formatName(params['title'] ?? '');
    final artist = formatName(params['artist'] ?? '');
    final album = formatName(params['album'] ?? '');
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

    try {
      final song = await getSongInfo(title, artist, album, requireMatch: true);
      if (song.songId <= 0) {
        return jsonResponse(200, {
          'comments': [],
          'total': 0,
          'hasMore': false,
        });
      }

      final base = config.wyyApiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
      final url = Uri.parse('$base/comment/new').replace(
        queryParameters: {
          'type': '0',
          'id': song.songId.toString(),
          'sortType': sort == 'hot' ? '2' : '3',
          'pageNo': page.toString(),
          'pageSize': limit.toString(),
          if (sort == 'latest' && page > 1) 'cursor': cursor!,
        },
      );
      final response = await HttpsUtils().get(host: url.toString());
      final body = response.body;
      final data = body is Map ? body['data'] : null;
      final comments = data is Map ? data['comments'] : null;
      if (response.code != 200 ||
          body is! Map ||
          body['code'] != 200 ||
          data is! Map ||
          comments is! List) {
        throw const FormatException('Unexpected /comment/new response');
      }

      // In time order, api-enhanced accepts the last comment's timestamp as
      // the next cursor. Primuse expects that cursor as a JSON string.
      final lastComment = comments.lastOrNull;
      final cursorValue =
          data['cursor'] ?? (lastComment is Map ? lastComment['time'] : null);
      final nextCursor = switch (cursorValue) {
        String value => value.trim(),
        int value => value.toString(),
        _ => null,
      };
      final canContinueLatest =
          nextCursor != null &&
          nextCursor.isNotEmpty &&
          nextCursor != '0' &&
          nextCursor != cursor;
      final hasMore =
          comments.isNotEmpty &&
          data['hasMore'] == true &&
          (sort == 'hot' || canContinueLatest);

      return jsonResponse(200, {
        'comments': comments,
        if (sort == 'hot' && page == 1 && data['hotComments'] is List)
          'hotComments': data['hotComments'],
        if (data['totalCount'] != null) 'total': data['totalCount'],
        'hasMore': hasMore,
        if (sort == 'latest' && hasMore) 'nextCursor': nextCursor,
      });
    } on Exception catch (error) {
      print('Primuse comment request failed: ${error.runtimeType}');
      return jsonResponse(502, {'error': 'api-enhanced request failed'});
    }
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

    final repo1 = await HttpsUtils().get(host: url);
    List<SongsComment> commentNewList = [];

    if (repo1.code == 200 && repo1.body['total'] > 0 && repo1.body['hotComments'] != null) {
      for (var item in repo1.body['hotComments']) {
        commentNewList.add(
          SongsComment(
            id: songInfo.songId.toString(),
            commentId: item['commentId'].toString(),
            nick: item['user']['nickname'] ?? '',
            avatarurl: item['user']['avatarUrl'],
            content: item['content'] ?? '',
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
            content: item['content'] ?? '',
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

  // Fetch song info from search API
  Future<SongsWYY> getSongInfo(String song, String artist, String album, {bool requireMatch = false}) async {
    String key = artist.isEmpty ? song : '$song/$artist';
    List<SongsWYY> songNewList = [];

    final base = config.wyyApiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
    final XResponse repo = await HttpsUtils().get(host: '$base/search?keywords=${Uri.encodeComponent(key)}', header: {'Content-Type': 'application/json'});
    final body = repo.body;

    if (requireMatch && (repo.code != 200 || body is! Map || body['code'] != 200)) {
      throw const FormatException('Unexpected /search response');
    }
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

            if (requireMatch && songNameSong == song && artist.isEmpty && album.isNotEmpty && albumNameSong == album) {
              songFullMatch = trackNew;
              break;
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
          } else if (songOnly.isNotEmpty && (!requireMatch || artist.isEmpty)) {
            print('Using song-only match');
            songFinlly = songOnly.first;
          } else if (!requireMatch) {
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
