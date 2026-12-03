import 'dart:convert';
import 'dart:math' as math;

import 'package:hangul_utils/hangul_utils.dart';
import 'package:kana_kit/kana_kit.dart';
import 'package:pinyin/pinyin.dart';
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'https_utils.dart';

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
        aliasIds.every((id) => id == initial.id)) {
      return initial.id;
    }

    // Search again with a different script, or just the title if the incoming
    // artist name may itself be an alias. Keep fallback requests bounded.
    final radioSearch = matcher.radioSearchUseful(tracks.values);
    final cloudKeywords = {
      keywords,
      query.title,
      _alternateKeywords(keywords),
      if (radioSearch) matcher.radioKeywords,
    };
    final cloudResults = await Future.wait([
      for (final key in cloudKeywords) _search('/cloudsearch', key, elapsed),
    ]);
    var upstreamIncomplete =
        primary == null || cloudResults.any((page) => page == null);
    for (final track in cloudResults.nonNulls.expand((items) => items)) {
      tracks.update(
        track.id,
        (old) => old.withDetails(track),
        ifAbsent: () => track,
      );
    }

    var match = matcher.best(tracks.values);
    if (match != null &&
        match.confident &&
        aliasIds.every((id) => id == match!.id)) {
      return match.id;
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
      if (match != null &&
          (match.confident || offset + 12 >= detailIds.length)) {
        return match.id;
      }
    }

    if (match == null && upstreamIncomplete) {
      throw const FormatException('Upstream lookup did not finish');
    }
    return match?.id;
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
    final artistNames = artists
        .map((artist) => artist['name'])
        .whereType<String>()
        .toList();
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
        for (final artist in artists) ..._names(artist),
        if (artistNames.length > 1) artistNames.join(' / '),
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
    {...detail.artists, ...artists},
    {...detail.albums, ...albums},
    detail.duration ?? duration,
    detail.recording ?? recording,
    detail.popularity ?? popularity,
    detail.identity ?? identity,
    detail.rightsHolder ?? rightsHolder,
    detail.releaseSlot ?? releaseSlot,
  );
}

final _containsKana = RegExp(r'[\u3041-\u30ff]');
final _containsHangul = RegExp(r'[\uac00-\ud7a3]');
final _punctuation = RegExp(r'[\p{P}\p{Z}\s]+', unicode: true);
final _latinMarks = RegExp(r'[\u0300-\u036f]');
const _kana = KanaKit();

class _Name {
  _Name(String source) : keys = _keys(source);
  final Map<String, int> keys;

  static String _fold(String value) => unicode
      .nfc(unicode.nfd(value).replaceAll(_latinMarks, ''))
      .replaceAll(_punctuation, '');

  static Map<String, int> _keys(String source) {
    final normalized = unicode.nfkc(source).toLowerCase();
    // Fold katakana for comparison without interpreting English as romaji.
    final kana = String.fromCharCodes(
      normalized.runes.map(
        (code) => code >= 0x30A1 && code <= 0x30F6 ? code - 0x60 : code,
      ),
    );
    final direct = _fold(kana);
    if (direct.isEmpty) return const {};
    final keys = {direct: 3};
    if (_containsKana.hasMatch(kana)) {
      keys.putIfAbsent(_fold(_kana.toRomaji(kana)), () => 1);
    } else if (_containsHangul.hasMatch(kana)) {
      keys.putIfAbsent(_fold(hangulRomainze(kana)), () => 1);
    } else if (ChineseHelper.containsChinese(kana)) {
      keys.putIfAbsent(
        _fold(ChineseHelper.convertToSimplifiedChinese(kana)),
        () => 2,
      );
    }
    keys.remove('');
    return keys;
  }

  int matches(_Name other) => keys.entries.fold(
    0,
    (best, entry) =>
        math.max(best, math.min(entry.value, other.keys[entry.key] ?? 0)),
  );

  int bestMatch(Iterable<String> names) =>
      names.fold(0, (best, name) => math.max(best, matches(_Name(name))));
}

enum _Version {
  live,
  remix,
  acoustic,
  instrumental,
  cover,
  remaster,
  demo,
  radio,
  spedUp,
  slowed,
  drumless,
}

final _bracketSuffix = RegExp(
  r'\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^】]*)】|\s[-–—]\s(.+))\s*$',
);
final _editionSuffix = RegExp(
  r'\s*([现現][场場]版|演唱[会會]版|混音版|翻唱版|伴奏版|[纯純]音[乐樂]版|不插[电電]版|重[制製]版|小[样樣]版|ライブ版|라이브 버전|\bradio edit|\bsped[ -]up(?: version)?|\bslowed(?:[ -]down)?(?: version)?)\s*$',
);
final _liveAlbum = RegExp(r'^live (?:at|in|from)\b|演唱会|现场录音');
final _liveLocation = RegExp(r'^live (?:at|in|from)\s+(.+)$');
final _year = RegExp(r'\b(?:19|20)\d{2}\b');
final _guestCredit = RegExp(
  r'\s*(?:\((?:feat\.?|ft\.?|featuring)\s+[^()]+\)|\[(?:feat\.?|ft\.?|featuring)\s+[^\[\]]+\])\s*$',
);
final _artistSeparators = RegExp(
  r'[/,，;；、]|\s+(?:&|feat\.?|ft\.?|featuring)\s+',
  caseSensitive: false,
);
final _editionNames = <_Version, RegExp>{
  _Version.live: RegExp(r'^(?:live\b|[0-9]{4}\s+live\b|现场|演唱会|ライブ|라이브)'),
  _Version.remix: RegExp(r'\b(?:remix|mix)\b|混音|リミックス|리믹스'),
  _Version.acoustic: RegExp(r'\bacoustic\b|不插电|アコースティック|어쿠스틱'),
  _Version.instrumental: RegExp(r'\binstrumental\b|伴奏|纯音乐|インスト|반주'),
  _Version.cover: RegExp(r'\bcover\b|翻唱|カバー|커버'),
  _Version.remaster: RegExp(r'\bremaster(?:ed)?\b|重制|リマスター|리마스터'),
  _Version.demo: RegExp(r'\bdemo\b|小样|デモ|데모'),
  _Version.radio: RegExp(r'\bradio (?:edit|version)\b|电台(?:剪辑|版)'),
  _Version.spedUp: RegExp(r'\bsped[ -]up\b|加速版'),
  _Version.slowed: RegExp(r'\bslowed\b|慢速版|降速版'),
  _Version.drumless: RegExp(r'\bdrumless\b'),
};

class _Title {
  _Title(String source) {
    final normalized = unicode
        .nfkc(source)
        .toLowerCase()
        .replaceFirst(_guestCredit, '')
        .trimRight();
    complete = _Name(normalized);
    final suffix =
        _bracketSuffix.firstMatch(normalized) ??
        _editionSuffix.firstMatch(normalized);
    final label = suffix?.group(0) ?? '';
    final edition = label
        .replaceFirst(RegExp(r'^[\s(\[【–—-]+'), '')
        .replaceFirst(RegExp(r'[\s)\]】]+$'), '');
    final simplified = ChineseHelper.convertToSimplifiedChinese(edition);
    version = _editionNames.entries
        .where((entry) => entry.value.hasMatch(simplified))
        .firstOrNull
        ?.key;
    liveLocation = _location(simplified);
    year = _year.firstMatch(simplified)?.group(0);
    if (version == _Version.remix || version == _Version.remaster) {
      final label = simplified
          .replaceAll(_editionNames[version]!, '')
          .replaceAll(RegExp(r'\b(?:version|edition)\b|版'), '');
      final detail = _Name(label);
      if (detail.keys.isNotEmpty) editionDetail = detail;
    }
    name = version == null
        ? complete
        : _Name(normalized.substring(0, suffix!.start));
  }

  late final _Name complete;
  late final _Name name;
  late final _Version? version;
  late final _Name? liveLocation;
  late final String? year;
  _Name? editionDetail;
}

_Version? _albumVersion(String source) {
  if (source.isEmpty) return null;
  final normalized = ChineseHelper.convertToSimplifiedChinese(
    unicode.nfkc(source).toLowerCase(),
  );
  return _Title(normalized).version ??
      (_liveAlbum.hasMatch(normalized) ? _Version.live : null);
}

_Name? _location(String text) {
  final location = _liveLocation.firstMatch(text)?.group(1);
  return location == null ? null : _Name(location);
}

class _Matcher {
  _Matcher(this.query)
    : _title = _Title(query.title),
      _artist = _Name(query.artist),
      _album = _Name(query.album),
      _artistParts = query.artist
          .split(_artistSeparators)
          .where((part) => part.trim().isNotEmpty)
          .map(_Name.new)
          .toList();

  final SongQuery query;
  final _Title _title;
  final _Name _artist;
  final _Name _album;
  final List<_Name> _artistParts;
  late final _Version? _version = _title.version ?? _albumVersion(query.album);
  late final _Name? _locationHint =
      _title.liveLocation ?? _location(unicode.nfkc(query.album).toLowerCase());
  late final _Title _albumTitle = _Title(query.album);
  _Name get title => _title.name;
  String get radioKeywords => _title.version == _Version.radio
      ? '${query.title} ${query.artist}'.trim()
      : '${query.title} (Radio Edit) ${query.artist}'.trim();

  bool radioSearchUseful(Iterable<_Track> tracks) {
    if (_version == _Version.radio) return true;
    final duration = query.duration;
    return _version == null &&
        duration != null &&
        query.artist.isNotEmpty &&
        tracks.any(
          (track) =>
              (track.duration ?? 0) - duration >= 45 &&
              _titleScore(track) >= 9 &&
              _artistScore(track) >= 2,
        );
  }

  int _titleScore(_Track track) {
    final primary = _Title(track.titles.first);
    final album = track.albums.firstOrNull ?? '';
    final albumTitle = _Title(album);
    final primaryVersion =
        primary.version ?? albumTitle.version ?? _albumVersion(album);
    final difference = _durationDifference(track);
    final isNearbyRadio =
        _version == null &&
        primaryVersion == _Version.radio &&
        difference != null &&
        difference <= 5;
    final wantedVersion = isNearbyRadio ? _Version.radio : _version;
    if (primaryVersion != null && primaryVersion != wantedVersion) return 0;
    final detail =
        _title.editionDetail ??
        (_albumTitle.version == wantedVersion
            ? _albumTitle.editionDetail
            : null);
    final year = _title.year ?? _albumTitle.year;
    final fromRadioSingle =
        wantedVersion == _Version.radio &&
        albumTitle.version == _Version.radio &&
        primary.name.matches(albumTitle.name) >= 2;
    final locationHint = _locationHint;
    var best = 0;
    for (final name in track.titles) {
      final isPrimary = name == track.titles.first;
      final candidate = isPrimary ? primary : _Title(name);
      final version = candidate.version ?? primaryVersion;
      if (version != wantedVersion) continue;
      if (detail != null) {
        final label =
            primary.editionDetail ??
            candidate.editionDetail ??
            albumTitle.editionDetail;
        if (label == null || detail.matches(label) < 2) continue;
      }
      if (wantedVersion == _Version.live &&
          year != null &&
          year != (primary.year ?? candidate.year ?? albumTitle.year)) {
        continue;
      }
      if (locationHint != null) {
        final location =
            candidate.liveLocation ??
            primary.liveLocation ??
            _location(unicode.nfkc(album).toLowerCase());
        if (location == null || locationHint.matches(location) == 0) continue;
      }
      final strength = title.matches(candidate.name);
      if (strength > 0) {
        final exactEdition =
            _version != null &&
            _title.complete.matches(candidate.complete) >= 2;
        best = math.max(
          best,
          strength * 3 +
              (isPrimary ? 1 : 0) +
              (exactEdition ? 2 : 0) +
              (fromRadioSingle ? 3 : 0),
        );
      }
    }
    return best;
  }

  int _artistScore(_Track track) {
    final strength = _artist.bestMatch(track.artists);
    if (strength != 0 || _artistParts.length < 2) return strength;
    return _artistParts
        .map((name) => name.bestMatch(track.artists))
        .reduce(math.min);
  }

  double? _durationDifference(_Track track) {
    final input = query.duration;
    final duration = track.duration;
    return input == null || duration == null ? null : (input - duration).abs();
  }

  int detailPriority(_Track track) {
    final difference = _durationDifference(track);
    return _titleScore(track) +
        _artistScore(track) * 3 +
        _album.bestMatch(track.albums) * 2 +
        (difference != null && difference <= 5 ? 3 : 0);
  }

  static bool _hasCloseCatalogTracks(
    _Track preferred,
    Iterable<_Track> others,
  ) {
    final identity = preferred.identity;
    final copyright = preferred.rightsHolder;
    final slot = preferred.releaseSlot;
    final duration = preferred.duration;
    final preferredAlbum = _Name(preferred.albums.firstOrNull ?? '');
    if (identity == null ||
        copyright == null ||
        slot == null ||
        duration == null ||
        preferredAlbum.keys.isEmpty) {
      return false;
    }

    // A similarly named release with the same disc/track position anchors the
    // comparison. Official compilations can differ in album and track position.
    var sharesReleaseSlot = false;
    var shortest = duration;
    var longest = duration;
    for (final track in others) {
      final otherDuration = track.duration;
      final album = track.albums.firstOrNull;
      if (track.identity != identity ||
          track.rightsHolder != copyright ||
          otherDuration == null ||
          album == null) {
        return false;
      }
      shortest = math.min(shortest, otherDuration);
      longest = math.max(longest, otherDuration);
      if (preferredAlbum.matches(_Name(album)) >= 2) {
        if (track.releaseSlot != slot) return false;
        sharesReleaseSlot = true;
      }
    }
    return sharesReleaseSlot && longest - shortest <= 1.5;
  }

  ({int id, bool confident})? best(
    Iterable<_Track> tracks, {
    bool allowCatalogPreference = false,
  }) {
    final bestTracks = <({_Track track, bool confident, bool exactIdentity})>[];
    var bestScore = 0;
    for (final track in tracks) {
      final title = _titleScore(track);
      final artist = _artistScore(track);
      if (title == 0 || (query.artist.isNotEmpty && artist == 0)) continue;
      final album = _album.bestMatch(track.albums);
      final inputDuration = query.duration;
      final difference = _durationDifference(track);
      if (difference != null &&
          difference > math.max(12, inputDuration! * 0.08)) {
        continue;
      }
      final durationScore = difference == null
          ? 0
          : difference <= 2
          ? 6
          : difference <= 5
          ? 3
          : 0;
      final score = title + artist * 3 + album * 2 + durationScore;
      if (score < bestScore) continue;
      if (score > bestScore) {
        bestScore = score;
        bestTracks.clear();
      }
      bestTracks.add((
        track: track,
        exactIdentity: title >= 9 && artist == 3,
        confident:
            (title >= 9 && artist == 3 ||
                title >= 6 &&
                    artist >= 2 &&
                    (album >= 2 || (difference != null && difference <= 2))) &&
            (query.album.isEmpty || album >= 2) &&
            (inputDuration == null || (difference != null && difference <= 5)),
      ));
    }
    if (bestTracks.isEmpty) return null;
    var winner = bestTracks.first;
    final recording = winner.track.recording;
    final sameRecording =
        recording != null &&
        bestTracks.every((candidate) => candidate.track.recording == recording);
    if (bestTracks.length > 1 && !sameRecording) {
      if (!allowCatalogPreference ||
          _version != null ||
          bestTracks.any((candidate) {
            final difference = _durationDifference(candidate.track);
            return !candidate.exactIdentity ||
                candidate.track.popularity == null ||
                (query.duration != null &&
                    (difference == null || difference > 5));
          })) {
        return null;
      }

      // Only break a tie by catalog prominence when every candidate fits
      // the supplied duration and no explicit edition has been requested.
      bestTracks.sort(
        (a, b) => b.track.popularity!.compareTo(a.track.popularity!),
      );
      final preferred = bestTracks.first.track;
      final popularity = preferred.popularity!;
      final runnerUp = bestTracks[1].track.popularity!;
      final others = bestTracks.skip(1).map((candidate) => candidate.track);
      if (popularity - runnerUp >= 15 &&
          popularity >= runnerUp * 2 &&
          _hasCloseCatalogTracks(preferred, others)) {
        return (id: preferred.id, confident: bestTracks.first.confident);
      }
      if (popularity < 70 || popularity - runnerUp < 35) {
        return null;
      }
      final preferredAlbum = _Name(preferred.albums.firstOrNull ?? '');
      if (preferredAlbum.keys.isEmpty ||
          others.any((track) {
            final album = track.albums.firstOrNull;
            return album == null || preferredAlbum.matches(_Name(album)) >= 2;
          })) {
        return null;
      }
      return (id: preferred.id, confident: false);
    }
    for (final candidate in bestTracks.skip(1)) {
      final popularity = candidate.track.popularity ?? 0;
      final winnerPopularity = winner.track.popularity ?? 0;
      if (popularity > winnerPopularity ||
          (popularity == winnerPopularity &&
              candidate.track.id < winner.track.id)) {
        winner = candidate;
      }
    }
    return (id: winner.track.id, confident: winner.confident);
  }
}
