import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:hangul_utils/hangul_utils.dart';
import 'package:kana_kit/kana_kit.dart';
import 'package:pinyin/pinyin.dart';
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'https_utils.dart';

part 'song_matcher.dart';

const commentRequestTimeout = Duration(seconds: 6);

typedef _CommentCount = ({int? total, bool hasComments});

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
  final _pending = <({SongQuery query, int? emptySource}), Future<int?>>{};
  final _commentCounts = <int, ({_CommentCount count, DateTime expires})>{};
  // Cache provider names, not a winner: a shared alias can identify different
  // artists for different songs.
  final _artistNameCache = <String, ({List<Map> rows, DateTime expires})>{};
  static const _lookupBudget = commentRequestTimeout;

  Future<int?> find(
    SongQuery query, {
    int? emptySource,
    Stopwatch? elapsed,
  }) async {
    final cached = _cache.remove(query);
    if (emptySource == null &&
        cached != null &&
        cached.id != emptySource &&
        cached.expires.isAfter(DateTime.now())) {
      _cache[query] = cached;
      return cached.id;
    }

    final clock = elapsed ?? (Stopwatch()..start());
    final remaining = commentRequestTimeout - clock.elapsed;
    if (remaining <= Duration.zero) {
      throw TimeoutException('Comment lookup deadline exceeded');
    }
    final lookup = (query: query, emptySource: emptySource);
    final pending = _pending.putIfAbsent(lookup, () async {
      try {
        final match = await _find(
          query,
          emptySource: emptySource,
          elapsed: clock,
        );
        if (match != null) {
          if (_cache.length >= 128) _cache.remove(_cache.keys.first);
          _cache[query] = (
            id: match,
            expires: DateTime.now().add(const Duration(minutes: 15)),
          );
        }
        return match;
      } finally {
        _pending.remove(lookup);
      }
    });
    return pending.timeout(remaining);
  }

  Future<int?> _find(
    SongQuery query, {
    int? emptySource,
    required Stopwatch elapsed,
  }) async {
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
    if (emptySource == null &&
        initial.confident &&
        aliasIds.every((id) => id == initial.candidates.first.track.id)) {
      return initial.candidates.first.track.id;
    }

    // Search again with a different script, or just the title if the incoming
    // artist name may itself be an alias. Keep fallback requests bounded.
    final radioSearch = matcher.radioSearchUseful(tracks.values);
    final relaxedTitle = matcher.relaxedSearchTitle;
    final cloudKeywords = {
      keywords,
      matcher.searchTitle,
      _alternateKeywords(keywords),
      if (matcher.leadArtist.isNotEmpty)
        '${matcher.searchTitle} ${matcher.leadArtist}',
      ?matcher.creditSearchKeywords,
      if (radioSearch) matcher.radioKeywords,
      if (relaxedTitle != null) '$relaxedTitle ${query.artist}'.trim(),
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
    if (emptySource == null &&
        match.confident &&
        aliasIds.every((id) => id == match.candidates.first.track.id)) {
      return match.candidates.first.track.id;
    }

    // When even artist/title evidence is missing, look in the release catalog
    // while the regular details are loading. Share the same lookup budget.
    Future<({List<_Track> tracks, bool incomplete, int? artistId})>? catalog;
    if (aliasIds.isEmpty &&
        !matcher.hasPlausibleIdentity(tracks.values) &&
        matcher.catalogArtist.isNotEmpty) {
      catalog = _catalog(query, matcher.catalogArtist, elapsed, tracks.values);
    }

    final detailIds = {
      ...aliasIds,
      ?emptySource,
      ...matcher.detailOrder(tracks.values),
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
      match = matcher.best(tracks.values);
      if (emptySource == null && match.confident && catalog == null) {
        return match.candidates.first.track.id;
      }
    }

    if (catalog != null ||
        (match.needsCatalog && matcher.catalogArtist.isNotEmpty)) {
      final recovered =
          await (catalog ??
              _catalog(query, matcher.catalogArtist, elapsed, tracks.values));
      for (final track in recovered.tracks) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
      matcher.resolvedArtist = recovered.artistId;
      matcher.catalogTracks.addAll(recovered.tracks.map((track) => track.id));
      upstreamIncomplete |= recovered.incomplete;
    }
    match = matcher.best(tracks.values, allowCatalogPreference: true);
    // The requested album can point to a different recording. If several
    // length-matched studio editions remain, look up the artist's main entry.
    final artistId = matcher.resolvedArtist;
    if (artistId != null &&
        match.reason == 'ambiguous_recording' &&
        match.leaders.every((candidate) => candidate.albumVersionFallback)) {
      final recovered = await _artistCatalog(artistId, elapsed, query);
      for (final track in recovered.tracks) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
      matcher.catalogTracks.addAll(recovered.tracks.map((track) => track.id));
      upstreamIncomplete |= recovered.incomplete;
      match = matcher.best(tracks.values, allowCatalogPreference: true);
    }
    if (elapsed.elapsed >= commentRequestTimeout) {
      throw TimeoutException('Comment lookup deadline exceeded');
    }
    if (match.candidates.isEmpty && upstreamIncomplete) {
      throw const FormatException('Upstream lookup did not finish');
    }
    if (match.candidates.isEmpty) {
      final summary = match.leaders
          .map((candidate) {
            final length =
                candidate.durationDifference?.toStringAsFixed(2) ?? '-';
            return '${candidate.track.id}:'
                '${candidate.score.toStringAsFixed(1)}'
                '/title=${candidate.title.toStringAsFixed(2)}'
                '/artist=${candidate.artist.toStringAsFixed(2)}'
                '/album=${candidate.album}/duration_gap=$length';
          })
          .join(',');
      print(
        'Comment lookup: ${match.reason}${summary.isEmpty ? '' : ' candidates=$summary'}',
      );
      return null;
    }
    final eligible = match.candidates
        .where((candidate) => candidate.track.id != emptySource)
        .toList();
    if (emptySource != null) {
      final anchor = tracks[emptySource];
      if (anchor == null) return null;
      eligible.removeWhere(
        (candidate) => !matcher._sameCommentGroup(anchor, candidate.track),
      );
    }
    if (eligible.isEmpty) return null;
    final commentSource = await _chooseCommentSource(eligible, elapsed);
    if (match.reason != 'matched') {
      print('Comment lookup: ${match.reason} id=$commentSource');
    }
    return commentSource;
  }

  Future<int> _chooseCommentSource(
    List<_Candidate> candidates,
    Stopwatch elapsed,
  ) async {
    final first = candidates.first.track.id;
    if (candidates.length == 1) return first;
    final sources = candidates.take(12).toList();
    var choice = 0;
    var bestTotal = 0;
    var foundComments = false;
    for (var offset = 0; offset < sources.length; offset += 3) {
      if (elapsed.elapsed >= _lookupBudget) break;
      final batch = sources.skip(offset).take(3);
      final counts = await Future.wait([
        for (final candidate in batch)
          _commentCount(candidate.track.id, elapsed),
      ]);
      for (final (index, count) in counts.indexed) {
        // A nonempty sample without a total is useful evidence. Known positive
        // totals take priority and timeouts leave the catalog order available.
        final total = count?.total ?? 0;
        final hasComments = total > 0 || (count?.hasComments ?? false);
        if (total > bestTotal || (!foundComments && hasComments)) {
          bestTotal = total;
          foundComments = true;
          choice = offset + index;
        }
      }
      if (foundComments) break;
    }
    return sources[choice].track.id;
  }

  Future<_CommentCount?> _commentCount(int id, Stopwatch elapsed) async {
    final cached = _commentCounts.remove(id);
    if (cached != null && cached.expires.isAfter(DateTime.now())) {
      _commentCounts[id] = cached;
      return cached.count;
    }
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
    final comments = data['comments'];
    final featured = data['hotComments'];
    final hasComments =
        (comments is List && comments.isNotEmpty) ||
        (featured is List && featured.isNotEmpty);
    final count = (
      total: total != null && (total > 0 || (total == 0 && !hasComments))
          ? total
          : null,
      hasComments: hasComments,
    );
    if (count.total == null && !hasComments) return null;
    if (_commentCounts.length >= 256) {
      _commentCounts.remove(_commentCounts.keys.first);
    }
    _commentCounts[id] = (
      count: count,
      expires: DateTime.now().add(const Duration(minutes: 5)),
    );
    return count;
  }

  Future<({List<_Track> tracks, bool incomplete, int? artistId})> _catalog(
    SongQuery query,
    String lead,
    Stopwatch elapsed,
    Iterable<_Track> evidence,
  ) async {
    final wantedAlbum = _Title(_albumText(query.album));
    final albumKeywords = <String>{
      if (query.album.isNotEmpty) query.album,
      if (wantedAlbum.contentRating != null) wantedAlbum.withoutRating,
      if (wantedAlbum.hasQualifier && wantedAlbum.version == null)
        wantedAlbum.baseText,
    };
    final results = await Future.wait([
      _catalogSearch(lead, '100', 'artists', elapsed),
      for (final album in albumKeywords)
        _catalogSearch('$album $lead', '10', 'albums', elapsed),
    ]);
    final artistRows = results.first;
    final resolved = await _resolveCatalogArtist(
      query,
      _catalogArtists(lead, artistRows ?? []),
      evidence,
      elapsed,
    );
    final artist = resolved.artist;
    if (artist == null) {
      return (
        tracks: <_Track>[],
        incomplete: artistRows == null || resolved.incomplete,
        artistId: null,
      );
    }

    final id = artist['id'] as int;
    if (albumKeywords.isEmpty) {
      return _artistCatalog(id, elapsed, query, hotTracks: resolved.hotTracks);
    }

    int albumAffinity(Map album) {
      final id = album['id'];
      if (id is! int || id <= 0) return 0;
      var best = 0;
      for (final name in _Track._names(album)) {
        final title = _Title(_albumText(name));
        if (wantedAlbum.ratingConflictsWith(title)) {
          continue;
        }
        if (wantedAlbum.complete.matches(title.complete) >= 2) return 3;
        if (wantedAlbum.version != title.version) continue;
        final strength = wantedAlbum.name.matches(title.name) >= 2
            ? 2
            : wantedAlbum.canCompareBase(title)
            ? 1
            : 0;
        best = math.max(best, strength);
      }
      return best;
    }

    Map? preferredAlbum(Iterable<Map> albums) {
      final best = <int, Map>{};
      var strength = 0;
      for (final album in albums) {
        final affinity = albumAffinity(album);
        if (affinity == 0 || affinity < strength) continue;
        if (affinity > strength) best.clear();
        best[album['id'] as int] = album;
        strength = affinity;
      }
      if (strength == 1 && best.length > 1) return null;
      return best.values.firstOrNull;
    }

    final searchAlbums = results.skip(1).nonNulls.expand((page) => page);
    Map? album = preferredAlbum(
      searchAlbums.where((row) {
        final credits = row['artists'];
        final main = row['artist'];
        return (main is Map && main['id'] == id) ||
            (credits is List &&
                credits.whereType<Map>().any((artist) => artist['id'] == id));
      }),
    );
    if (album == null) {
      final response = await _get('/artist/album', {
        'id': '$id',
        'limit': '100',
      }, elapsed);
      final albums = response?['hotAlbums'];
      if (albums is! List) {
        return (tracks: <_Track>[], incomplete: true, artistId: id);
      }
      album = preferredAlbum(albums.whereType<Map>());
    }
    if (album == null) {
      return _artistCatalog(id, elapsed, query, hotTracks: resolved.hotTracks);
    }
    final response = await _get('/album', {'id': '${album['id']}'}, elapsed);
    final songs = response?['songs'];
    if (songs is! List) {
      return (tracks: <_Track>[], incomplete: true, artistId: id);
    }
    return (
      tracks: _tracks([
        for (final song in songs.whereType<Map>())
          {
            ...song,
            'al': {
              ...album,
              if (response?['album'] case final Map data) ...data,
              if ((song['al'] ?? song['album']) case final Map data) ...data,
            },
          },
      ]).toList(),
      incomplete: false,
      artistId: id,
    );
  }

  Future<({List<_Track> tracks, bool incomplete, int? artistId})>
  _artistCatalog(
    int artistId,
    Stopwatch elapsed,
    SongQuery query, {
    List<_Track>? hotTracks,
  }) async {
    final response = hotTracks == null
        ? await _get('/artists', {'id': '$artistId'}, elapsed)
        : null;
    final songs = hotTracks ?? response?['hotSongs'];
    final tracks = hotTracks?.toList() ?? _tracks(songs).toList();
    final matcher = _Matcher(query)..resolvedArtist = artistId;
    var incomplete = songs is! List;
    if (!matcher.hasPlausibleIdentity(tracks)) {
      final catalog = await _get('/artist/songs', {
        'id': '$artistId',
        'order': 'hot',
        'limit': '100',
        'offset': '0',
      }, elapsed);
      final catalogSongs = catalog?['songs'];
      tracks.addAll(_tracks(catalogSongs));
      incomplete |= catalogSongs is! List;
    }
    return (tracks: tracks, incomplete: incomplete, artistId: artistId);
  }

  List<Map> _catalogArtists(String lead, List<Map> candidates) {
    String primaryName(String value) =>
        ChineseHelper.convertToSimplifiedChinese(
          unicode.nfkc(value).trim().toLowerCase(),
        );
    final name = primaryName(lead);
    final valid = candidates.where(
      (artist) =>
          artist['id'] is int &&
          (artist['id'] as int) > 0 &&
          artist['name'] is String,
    );
    final exact = valid
        .where(
          (artist) => _Track._names(
            artist,
          ).expand(_artistNames).any((alias) => primaryName(alias) == name),
        )
        .toList();
    final normalized = _Name(lead);
    final matching = exact.isNotEmpty
        ? exact
        : valid
              .where(
                (artist) =>
                    normalized.bestMatch(
                      _Track._names(artist).expand(_artistNames),
                    ) >=
                    2,
              )
              .toList();
    return {
      for (final artist in matching) artist['id']: artist,
    }.values.toList();
  }

  Future<({Map? artist, List<_Track>? hotTracks, bool incomplete})>
  _resolveCatalogArtist(
    SongQuery query,
    List<Map> candidates,
    Iterable<_Track> evidence,
    Stopwatch elapsed,
  ) async {
    if (candidates.length < 2) {
      return (
        artist: candidates.firstOrNull,
        hotTracks: null,
        incomplete: false,
      );
    }

    bool supports(Map artist, Iterable<_Track> tracks) {
      final id = artist['id'] as int;
      final matcher = _Matcher(query)..resolvedArtist = id;
      return tracks.any((track) {
        if (!track.artistIds.contains(id)) return false;
        final match = matcher._score(track);
        return match != null &&
            match.title >= .97 &&
            match.artist >= .9 &&
            (query.duration == null ||
                (match.durationDifference ?? double.infinity) <= 2);
      });
    }

    final supported = candidates
        .where((artist) => supports(artist, evidence))
        .toList();
    if (supported.isNotEmpty) {
      return (
        artist: supported.length == 1 ? supported.single : null,
        hotTracks: null,
        incomplete: false,
      );
    }

    // Preserve the existing dominant-catalog fallback, but only after checking
    // song evidence, and treat translated names just like primary names.
    int musicSize(Map artist) =>
        artist['musicSize'] is int ? artist['musicSize'] as int : 0;
    final ranked = [...candidates]
      ..sort((a, b) => musicSize(b).compareTo(musicSize(a)));
    final leading = ranked.first;
    final albums = leading['albumSize'];
    if (musicSize(leading) >= 20 &&
        albums is int &&
        albums >= 3 &&
        musicSize(leading) >= math.max(1, musicSize(ranked[1])) * 10) {
      return (artist: leading, hotTracks: null, incomplete: false);
    }

    // Ambiguous names justify a small, parallel probe, not an unbounded crawl.
    if (candidates.length > 3) {
      return (artist: null, hotTracks: null, incomplete: false);
    }
    final pages = await Future.wait([
      for (final artist in candidates)
        _get('/artists', {'id': '${artist['id']}'}, elapsed),
    ]);
    final winners = <({Map artist, List<_Track> tracks})>[];
    for (final (index, page) in pages.indexed) {
      final tracks = _tracks(page?['hotSongs']).toList();
      if (supports(candidates[index], tracks)) {
        winners.add((artist: candidates[index], tracks: tracks));
      }
    }
    final incomplete = pages.any((page) => page?['hotSongs'] is! List);
    return (
      artist: !incomplete && winners.length == 1 ? winners.single.artist : null,
      hotTracks: !incomplete && winners.length == 1
          ? winners.single.tracks
          : null,
      incomplete: incomplete,
    );
  }

  Future<List<Map>?> _catalogSearch(
    String keywords,
    String type,
    String key,
    Stopwatch elapsed,
  ) async {
    final cached = type == '100' ? _artistNameCache.remove(keywords) : null;
    if (cached != null && cached.expires.isAfter(DateTime.now())) {
      _artistNameCache[keywords] = cached;
      return cached.rows;
    }
    final response = await _get('/cloudsearch', {
      'keywords': keywords,
      'type': type,
      'limit': '8',
    }, elapsed);
    final result = response?['result'];
    if (result is! Map) return null;
    final rows = result[key];
    if (rows is List) {
      final artists = rows.whereType<Map>().toList();
      if (type == '100' && artists.isNotEmpty) {
        if (_artistNameCache.length >= 128) {
          _artistNameCache.remove(_artistNameCache.keys.first);
        }
        _artistNameCache[keywords] = (
          rows: artists,
          expires: DateTime.now().add(const Duration(minutes: 5)),
        );
      }
      return artists;
    }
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
    this.artistCreditCount,
    this.studioRelease,
    this.liveRelease,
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
  final int artistCreditCount;
  final bool studioRelease;
  final bool liveRelease;
  late final titleInfo = titles.map(_Title.new).toList();
  late final albumTitles = albums
      .map((name) => _Title(_albumText(name)))
      .toList();
  late final albumInfo = albumTitles.firstOrNull ?? _Title('');
  late final rating = titleInfo.first.contentRating ?? albumInfo.contentRating;
  late final versions = <_Version>{
    ...titleInfo.first.versions,
    ...albumInfo.versions,
    ?_albumVersion(albums.firstOrNull ?? '', albumInfo),
    if (liveRelease) _Version.live,
  };
  late final version = _Version.values.where(versions.contains).firstOrNull;
  late final liveLocation =
      titleInfo.first.liveLocation ??
      albumInfo.liveLocation ??
      _location(albumInfo.baseText);
  late final liveYear =
      titleInfo.first.years[_Version.live] ??
      albumInfo.years[_Version.live] ??
      _year.firstMatch(albumInfo.baseText)?[0];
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
    final album = song['al'] ?? song['album'];
    final releaseType = album is Map
        ? album['type']?.toString().trim().toLowerCase()
        : null;
    final releaseSubtype = album is Map
        ? album['subType']?.toString().trim().toLowerCase()
        : null;
    return _Track(
      id,
      {name, ..._names(song), ...?aliases?.titles},
      {
        for (final artist in creditedArtists) ..._names(artist),
        ...?aliases?.artists,
      },
      {..._names(album), ...?aliases?.albums},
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
      creditedArtists
          .map((artist) => artist['id'] ?? artist['name'])
          .whereType<Object>()
          .toSet()
          .length,
      const {'ep', 'single', '单曲', 'ep/single'}.contains(releaseType) ||
          const {'studio', 'studio album', '录音室版'}.contains(releaseSubtype),
      releaseSubtype != null &&
          _versionLabel(releaseSubtype)?.kind == _Version.live,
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
      'trans',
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
    detail.hasArtistIds
        ? detail.artistCreditCount
        : math.max(artistCreditCount, detail.artistCreditCount),
    detail.studioRelease || studioRelease,
    detail.liveRelease || liveRelease,
  );
}
