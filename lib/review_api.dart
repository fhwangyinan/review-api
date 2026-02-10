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
  AppConfig config;
  GetCommentList(this.config);

  Future<Response> init(Request request) async {
    Map<String, dynamic> params = request.requestedUri.queryParameters;
    if (params.isEmpty) {
      return Response(400, body: 'params error');
    }
    if (params['song_name'] == null || params['song_name'] == '' || params['singer_name'] == null || params['singer_name'] == '') {
      return Response(400, body: 'params error');
    }
    if (config.username.isNotEmpty || config.password.isNotEmpty) {
      if (!params.containsKey('token')) {
        return Response(403, body: 'missing token');
      }

      //  token
      var bytes = utf8.encode('${config.username}${config.password}${config.wyyApiBaseUrl}');
      Digest digest = sha256.convert(bytes);
      String serverToken = digest.toString();

      if (params['token'] != serverToken) {
        return Response(403, body: 'invalid token');
      }
    }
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
  Future<SongsWYY> getSongInfo(String song, String artist, String album) async {
    String key = '$song/$artist';
    List<SongsWYY> songNewList = [];

    final XResponse repo = await HttpsUtils().get(host: '${config.wyyApiBaseUrl}/search?keywords=${Uri.encodeComponent(key)}', header: {'Content-Type': 'application/json'});

    if (repo.body != null && (repo.body as Map).isNotEmpty && repo.body['code'] == 200) {
      if (repo.body['result'] != null && repo.body['result']['songCount'] > 0) {
        for (var i = 0; i < repo.body['result']['songs'].length; i++) {
          var song = repo.body['result']['songs'][i];
          var songIdSong = song['id'];

          if (songIdSong != null && songIdSong > 0) {
            String songNameSongTemp = formatName(song['name'] ?? '');
            String albumNameSongTemp = formatName(song['album']['name'] ?? '');

            // Build artist name list
            List artistTemp = [];
            List artistIdTemp = [];
            for (var sg in song['artists']) {
              artistTemp.add(sg['name']);
              artistIdTemp.add(sg['id']);
            }

            String singerNameSong = formatName(artistTemp.join('/'));

            SongsWYY track = SongsWYY()
              ..name = songNameSongTemp
              ..songId = song['id'] ?? 0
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
            if (songNewList.isNotEmpty) {
              print('Fallback to first search result');
              songFinlly = songNewList.first;
            } else {
              print('No matching song found');
            }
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
