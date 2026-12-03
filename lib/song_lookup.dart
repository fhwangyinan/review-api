import 'dart:convert';
import 'dart:math' as math;

import 'package:hangul_utils/hangul_utils.dart';
import 'package:kana_kit/kana_kit.dart';
import 'package:pinyin/pinyin.dart';
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'https_utils.dart';

part 'song_matcher.dart';

typedef SongQuery = ({
  String title,
  String artist,
  String album,
  double? duration,
});

class SongAliases {
  const SongAliases.empty() : _byId = const {};
  SongAliases._(this._byId);

  final Map<
    int,
    ({List<String> titles, List<String> artists, List<String> albums})
  >
  _byId;

  factory SongAliases.parse(String source) {
    final data = jsonDecode(source);
    if (data is! Map<String, dynamic>) {
      throw const FormatException('Expected aliases keyed by song ID');
    }
    final aliases =
        <
          int,
          ({List<String> titles, List<String> artists, List<String> albums})
        >{};
    for (final entry in data.entries) {
      final id = int.tryParse(entry.key);
      final names = entry.value;
      if (id == null || id <= 0 || names is! Map<String, dynamic>) {
        throw FormatException('Invalid alias entry for song ID ${entry.key}');
      }
      aliases[id] = (
        titles: _aliasList(names, 'titles'),
        artists: _aliasList(names, 'artists'),
        albums: _aliasList(names, 'albums'),
      );
    }
    return SongAliases._(aliases);
  }

  static List<String> _aliasList(Map<String, dynamic> entry, String field) {
    final values = entry[field];
    if (values == null) return const [];
    if (values is! List || values.any((value) => value is! String)) {
      throw FormatException('The $field field must be a list of strings');
    }
    return values
        .cast<String>()
        .map((value) => value.trim())
        .where((value) => value.isNotEmpty)
        .toList();
  }
}

class SongLookup {
  SongLookup(
    String upstream,
    this._http, {
    this.aliases = const SongAliases.empty(),
  }) : _upstream = upstream.replaceFirst(RegExp(r'/+$'), '');

  final String _upstream;
  final HttpsUtils _http;
  final SongAliases aliases;
  final _cache = <SongQuery, ({int id, DateTime expires})>{};
  final _pending = <SongQuery, Future<int?>>{};
  static const _lookupBudget = Duration(seconds: 6);

  Future<int?> find(SongQuery query) async {
    final cached = _cache.remove(query);
    if (cached != null && cached.expires.isAfter(DateTime.now())) {
      _cache[query] = cached;
      return cached.id;
    }

    return _pending.putIfAbsent(query, () async {
      try {
        final match = await _find(query);
        if (match != null) {
          if (_cache.length >= 128) _cache.remove(_cache.keys.first);
          _cache[query] = (
            id: match,
            expires: DateTime.now().add(const Duration(minutes: 15)),
          );
        }
        return match;
      } finally {
        _pending.remove(query);
      }
    });
  }

  Future<int?> _find(SongQuery query) async {
    final elapsed = Stopwatch()..start();
    final matcher = _Matcher(query);
    final keywords = [
      query.title,
      query.artist,
    ].where((value) => value.isNotEmpty).join(' ');
    final primary = await _search('/search', keywords, elapsed);
    matcher.noteSearch(primary ?? []);
    final tracks = <int, _Track>{
      for (final track in primary ?? <_Track>[]) track.id: track,
    };

    final aliasIds = aliases._byId.entries
        .where(
          (entry) => entry.value.titles.any(
            (title) => matcher.title.matches(_Title(title).name) >= 2,
          ),
        )
        .map((entry) => entry.key)
        .toList();
    final initial = matcher.best(tracks.values);
    if (initial != null &&
        initial.confident &&
        aliasIds.every((id) => id == initial.candidates.first.track.id)) {
      return initial.candidates.first.track.id;
    }

    // Search again with a different script, or just the title if the incoming
    // artist name may itself be an alias. Keep fallback requests bounded.
    final radioSearch = matcher.radioSearchUseful(tracks.values);
    final cloudKeywords = {
      keywords,
      matcher.searchTitle,
      _alternateKeywords(keywords),
      if (matcher.leadArtist.isNotEmpty)
        '${matcher.searchTitle} ${matcher.leadArtist}',
      ?matcher.creditSearchKeywords,
      if (radioSearch) matcher.radioKeywords,
    };
    final cloudResults = await Future.wait([
      for (final key in cloudKeywords) _search('/cloudsearch', key, elapsed),
    ]);
    var upstreamIncomplete =
        primary == null || cloudResults.any((page) => page == null);
    for (final page in cloudResults.nonNulls) {
      matcher.noteSearch(page);
      for (final track in page) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
    }

    var match = matcher.best(tracks.values);
    if (match != null &&
        match.confident &&
        aliasIds.every((id) => id == match!.candidates.first.track.id)) {
      return match.candidates.first.track.id;
    }

    // When even artist/title evidence is missing, look in the release catalog
    // while the regular details are loading. Share the same lookup budget.
    Future<({List<_Track> tracks, bool incomplete, int? artistId})>? catalog;
    if (aliasIds.isEmpty &&
        !matcher.hasPlausibleIdentity(tracks.values) &&
        matcher.catalogArtist.isNotEmpty) {
      catalog = _catalog(query, matcher.catalogArtist, elapsed);
    }

    final ranked = [
      for (final track in tracks.values)
        (id: track.id, priority: matcher.detailPriority(track)),
    ]..sort((a, b) => b.priority.compareTo(a.priority));
    final detailIds = {
      ...aliasIds,
      ...ranked.map((track) => track.id),
    }.take(24).toList();
    for (var offset = 0; offset < detailIds.length; offset += 12) {
      final batch = detailIds.skip(offset).take(12);
      final details = await _get('/song/detail', {
        'ids': batch.join(','),
      }, elapsed);
      if (details?['songs'] is! List) upstreamIncomplete = true;
      for (final track in _tracks(details?['songs'])) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
      match = matcher.best(tracks.values, allowCatalogPreference: true);
      if (match != null && match.confident && catalog == null) {
        return match.candidates.first.track.id;
      }
    }

    if (catalog != null ||
        (match == null && matcher.catalogArtist.isNotEmpty)) {
      final recovered =
          await (catalog ?? _catalog(query, matcher.catalogArtist, elapsed));
      for (final track in recovered.tracks) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
      matcher.resolvedArtist = recovered.artistId;
      upstreamIncomplete |= recovered.incomplete;
      match = matcher.best(tracks.values, allowCatalogPreference: true);
    }
    if (match == null && upstreamIncomplete) {
      throw const FormatException('Upstream lookup did not finish');
    }
    if (match == null) {
      print('Comment lookup: ${matcher.rejectionReason(tracks.values)}');
      return null;
    }
    return _chooseCommentSource(match.candidates, elapsed);
  }

  Future<int> _chooseCommentSource(
    List<_Candidate> candidates,
    Stopwatch elapsed,
  ) async {
    final first = candidates.first.track.id;
    if (candidates.length == 1) return first;
    final totals = await Future.wait([
      for (final candidate in candidates)
        _commentTotal(candidate.track.id, elapsed),
    ]);
    var choice = 0;
    var bestTotal = 0;
    for (var index = 0; index < totals.length; index++) {
      final total = totals[index];
      if (total != null && total > bestTotal) {
        bestTotal = total;
        choice = index;
      }
    }
    return candidates[choice].track.id;
  }

  Future<int?> _commentTotal(int id, Stopwatch elapsed) async {
    final result = await _get('/comment/new', {
      'type': '0',
      'id': '$id',
      'sortType': '2',
      'pageNo': '1',
      'pageSize': '1',
    }, elapsed);
    final data = result?['data'];
    if (data is! Map) return null;
    final rawTotal = data['totalCount'];
    final total = rawTotal is int
        ? rawTotal
        : int.tryParse(rawTotal?.toString() ?? '');
    if (total != null && total > 0) return total;
    final comments = data['comments'];
    return comments is List ? comments.length : null;
  }

  Future<({List<_Track> tracks, bool incomplete, int? artistId})> _catalog(
    SongQuery query,
    String lead,
    Stopwatch elapsed,
  ) async {
    final results = await Future.wait([
      _catalogSearch(lead, '100', 'artists', elapsed),
      if (query.album.isNotEmpty)
        _catalogSearch('${query.album} $lead', '10', 'albums', elapsed),
    ]);
    final artistRows = results.first;
    final artist = _catalogArtist(lead, artistRows ?? []);
    if (artist == null) {
      return (
        tracks: <_Track>[],
        incomplete: artistRows == null,
        artistId: null,
      );
    }

    final id = artist['id'] as int;
    if (query.album.isEmpty) {
      final response = await _get('/artists', {'id': '$id'}, elapsed);
      final songs = response?['hotSongs'];
      return (
        tracks: _tracks(songs).toList(),
        incomplete: songs is! List,
        artistId: id,
      );
    }

    final albumName = _Name(_albumText(query.album));
    bool matchesAlbum(Map album) =>
        album['id'] is int &&
        (album['id'] as int) > 0 &&
        albumName.bestMatch(_Track._names(album).map(_albumText)) >= 2;
    final searchAlbums = results.last ?? [];
    Map? album = searchAlbums.where(matchesAlbum).where((row) {
      final credits = row['artists'];
      final main = row['artist'];
      return (main is Map && main['id'] == id) ||
          (credits is List &&
              credits.whereType<Map>().any((artist) => artist['id'] == id));
    }).firstOrNull;
    if (album == null) {
      final response = await _get('/artist/album', {
        'id': '$id',
        'limit': '100',
      }, elapsed);
      final albums = response?['hotAlbums'];
      if (albums is! List) {
        return (tracks: <_Track>[], incomplete: true, artistId: id);
      }
      album = albums.whereType<Map>().where(matchesAlbum).firstOrNull;
    }
    if (album == null) {
      return (tracks: <_Track>[], incomplete: false, artistId: id);
    }
    final response = await _get('/album', {'id': '${album['id']}'}, elapsed);
    final songs = response?['songs'];
    if (songs is! List) {
      return (tracks: <_Track>[], incomplete: true, artistId: id);
    }
    return (
      tracks: _tracks([
        for (final song in songs.whereType<Map>())
          if (song['al'] == null && song['album'] == null)
            {...song, 'al': album}
          else
            song,
      ]).toList(),
      incomplete: false,
      artistId: id,
    );
  }

  Map? _catalogArtist(String lead, List<Map> candidates) {
    final name = unicode.nfkc(lead).trim().toLowerCase();
    final valid = candidates.where(
      (artist) =>
          artist['id'] is int &&
          (artist['id'] as int) > 0 &&
          artist['name'] is String,
    );
    final exact = valid
        .where(
          (artist) =>
              unicode.nfkc(artist['name'] as String).trim().toLowerCase() ==
              name,
        )
        .toList();
    if (exact.isNotEmpty) return exact.length == 1 ? exact.first : null;
    final normalized = _Name(lead);
    final matching = valid
        .where(
          (artist) =>
              normalized.bestMatch(
                _Track._names(artist).expand(_artistNames),
              ) >=
              2,
        )
        .toList();
    return matching.length == 1 ? matching.first : null;
  }

  Future<List<Map>?> _catalogSearch(
    String keywords,
    String type,
    String key,
    Stopwatch elapsed,
  ) async {
    final response = await _get('/cloudsearch', {
      'keywords': keywords,
      'type': type,
      'limit': '8',
    }, elapsed);
    final result = response?['result'];
    if (result is! Map) return null;
    final rows = result[key];
    if (rows is List) return rows.whereType<Map>().toList();
    return result.isEmpty ||
            result['${key.substring(0, key.length - 1)}Count'] == 0
        ? []
        : null;
  }

  String _alternateKeywords(String keywords) {
    final normalized = unicode.nfkc(keywords);
    if (_containsKana.hasMatch(normalized)) return _kana.toRomaji(normalized);
    if (_containsHangul.hasMatch(normalized)) return hangulRomainze(normalized);
    final simplified = ChineseHelper.convertToSimplifiedChinese(normalized);
    return simplified != keywords
        ? simplified
        : ChineseHelper.convertToTraditionalChinese(normalized);
  }

  Future<List<_Track>?> _search(
    String path,
    String keywords,
    Stopwatch elapsed,
  ) async {
    final response = await _get(path, {
      'keywords': keywords,
      'type': '1',
      'limit': '24',
    }, elapsed);
    if (response == null) return null;
    final result = response['result'];
    if (result is! Map) return null;
    final songs = result['songs'];
    if (songs is List) return _tracks(songs).toList();
    return result['songCount'] == 0 ? [] : null;
  }

  Iterable<_Track> _tracks(dynamic songs) sync* {
    if (songs is! List) return;
    for (final song in songs.whereType<Map>()) {
      final id = song['id'];
      final name = song['name'];
      if (id is int && id > 0 && name is String && name.trim().isNotEmpty) {
        yield _Track.fromApi(id, name, song, aliases._byId[id]);
      }
    }
  }

  Future<Map<String, dynamic>?> _get(
    String path,
    Map<String, String> query,
    Stopwatch elapsed,
  ) async {
    final remaining = _lookupBudget - elapsed.elapsed;
    if (remaining <= Duration.zero) return null;
    const perRequest = Duration(milliseconds: 2200);
    final url = Uri.parse('$_upstream$path').replace(queryParameters: query);
    try {
      final response = await _http.get(
        host: url.toString(),
        timeout: remaining < perRequest ? remaining : perRequest,
      );
      final body = response.body;
      return response.code == 200 &&
              body is Map<String, dynamic> &&
              body['code'] == 200
          ? body
          : null;
    } on Exception {
      return null;
    }
  }
}

typedef _TrackIdentity = ({String title, String artistIds});
typedef _Recording = ({_TrackIdentity identity, num durationMs, Record audio});
typedef _ReleaseSlot = ({int disc, int track});

class _Track {
  _Track(
    this.id,
    this.titles,
    this.artists,
    this.albums,
    this.duration,
    this.recording,
    this.popularity,
    this.identity,
    this.rightsHolder,
    this.releaseSlot,
    this.artistIds,
    this.hasArtistIds,
  );

  final int id;
  final Set<String> titles;
  final Set<String> artists;
  final Set<String> albums;
  final double? duration;
  final _Recording? recording;
  final num? popularity;
  final _TrackIdentity? identity;
  final int? rightsHolder;
  final _ReleaseSlot? releaseSlot;
  final Set<int> artistIds;
  final bool hasArtistIds;
  late final titleInfo = titles.map(_Title.new).toList();
  late final albumInfo = _Title(albums.firstOrNull ?? '');
  late final artistNames = artists
      .expand(_artistNames)
      .expand(_artistCreditForms)
      .toSet();

  factory _Track.fromApi(
    int id,
    String name,
    Map song,
    ({List<String> titles, List<String> artists, List<String> albums})? aliases,
  ) {
    final artistData = song['ar'] ?? song['artists'];
    final artists = artistData is List
        ? artistData.whereType<Map>().toList()
        : <Map>[];
    final creditedArtists = artists.where((artist) {
      final id = artist['id'];
      return id is! int || id > 0;
    });
    final rawDuration = song['dt'] ?? song['duration'];
    final duration =
        rawDuration is num && rawDuration.isFinite && rawDuration > 0
        ? rawDuration
        : null;
    final popularity = song['pop'] ?? song['popularity'];
    final identity = _identity(name, artists);
    final audio = _audioSignature(song);
    final rightsHolder = song['cp'] ?? song['copyrightId'];
    return _Track(
      id,
      {name, ..._names(song), ...?aliases?.titles},
      {
        for (final artist in creditedArtists) ..._names(artist),
        ...?aliases?.artists,
      },
      {..._names(song['al'] ?? song['album']), ...?aliases?.albums},
      duration == null ? null : duration / 1000,
      duration != null && identity != null && audio != null
          ? (identity: identity, durationMs: duration, audio: audio)
          : null,
      popularity is num && popularity.isFinite ? popularity : null,
      identity,
      rightsHolder is int && rightsHolder > 0 ? rightsHolder : null,
      _releaseSlot(song),
      artists
          .map((artist) => artist['id'])
          .whereType<int>()
          .where((id) => id > 0)
          .toSet(),
      artists.any((artist) => artist['id'] is int),
    );
  }

  static _TrackIdentity? _identity(String title, List<Map> artists) {
    if (artists.isEmpty) return null;
    final ids = artists.map((artist) => artist['id']).whereType<int>().toList();
    if (ids.length != artists.length || ids.any((id) => id <= 0)) return null;
    ids.sort();
    return (
      title: unicode.nfkc(title).trim().toLowerCase(),
      artistIds: ids.join(','),
    );
  }

  static _ReleaseSlot? _releaseSlot(Map song) {
    final rawDisc = song['cd'] ?? song['disc'];
    final disc = rawDisc is int
        ? rawDisc
        : int.tryParse(rawDisc?.toString().trim() ?? '');
    final track = song['no'];
    if (disc == null || disc <= 0 || track is! int || track <= 0) return null;
    return (disc: disc, track: track);
  }

  static Record? _audioSignature(Map song) {
    final legacy = song['hMusic'];
    final high = song['h'];
    final fileId = legacy is Map
        ? legacy['id']
        : high is Map
        ? high['fid']
        : null;
    if (fileId is int && fileId > 0) return (fileId: fileId);

    // A single lossy size can match different tracks at the same bitrate.
    final encoding = _encoding(high);
    if (encoding == null) return null;
    final lossless = song['sq'];
    final losslessBytes = lossless is Map ? lossless['size'] : null;
    if (losslessBytes is int && losslessBytes > 0) {
      return (high: encoding, losslessBytes: losslessBytes);
    }
    final medium = _encoding(song['m']);
    return medium == null ? null : (high: encoding, medium: medium);
  }

  static ({int bytes, num volume})? _encoding(Object? data) {
    if (data is! Map) return null;
    final bytes = data['size'];
    final volume = data['vd'];
    return bytes is int &&
            bytes > 0 &&
            volume is num &&
            volume.isFinite &&
            volume != 0
        ? (bytes: bytes, volume: volume)
        : null;
  }

  static Iterable<String> _names(dynamic value) sync* {
    if (value is! Map) return;
    for (final field in [
      'name',
      'alia',
      'alias',
      'aliases',
      'tns',
      'transNames',
      'transName',
    ]) {
      final names = value[field];
      if (names is String && names.isNotEmpty) yield names;
      if (names is List) {
        yield* names.whereType<String>().where((name) => name.isNotEmpty);
      }
    }
  }

  _Track withDetails(_Track detail) => _Track(
    id,
    {...detail.titles, ...titles},
    detail.hasArtistIds ? detail.artists : {...detail.artists, ...artists},
    {...detail.albums, ...albums},
    detail.duration ?? duration,
    detail.recording ?? recording,
    detail.popularity ?? popularity,
    detail.identity ?? identity,
    detail.rightsHolder ?? rightsHolder,
    detail.releaseSlot ?? releaseSlot,
    detail.hasArtistIds ? detail.artistIds : artistIds,
    detail.hasArtistIds || hasArtistIds,
  );
}
