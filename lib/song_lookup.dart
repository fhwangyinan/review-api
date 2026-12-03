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
  SongLookup(String upstream, {this.aliases = const SongAliases.empty()})
    : _upstream = upstream.replaceFirst(RegExp(r'/+$'), '');

  final String _upstream;
  final SongAliases aliases;
  final _cache = <SongQuery, ({int id, DateTime expires})>{};

  Future<int?> find(SongQuery query) async {
    final cached = _cache[query];
    if (cached != null && cached.expires.isAfter(DateTime.now())) {
      return cached.id;
    }
    _cache.remove(query);

    final match = await _find(query);
    if (match != null) {
      // Keep the track stable while the caller moves through comment pages.
      if (_cache.length >= 128) _cache.remove(_cache.keys.first);
      _cache[query] = (
        id: match,
        expires: DateTime.now().add(const Duration(minutes: 15)),
      );
    }
    return match;
  }

  Future<int?> _find(SongQuery query) async {
    final matcher = _Matcher(query);
    final keywords = [
      query.title,
      query.artist,
    ].where((value) => value.isNotEmpty).join(' ');
    final primary = await _search('/search', keywords);
    final tracks = <int, _Track>{
      for (final track in primary ?? <_Track>[]) track.id: track,
    };

    final aliasIds = aliases._byId.entries
        .where(
          (entry) => entry.value.titles.any(
            (title) => matcher.title.matches(_Title(title).name) >= 2,
          ),
        )
        .map((entry) => entry.key);
    final initial = matcher.best(tracks.values);
    if (initial != null &&
        initial.confident &&
        aliasIds.every((id) => id == initial.id)) {
      return initial.id;
    }

    // Search again with a different script, or just the title if the incoming
    // artist name may itself be an alias. Keep fallback requests bounded.
    final cloudResults = await Future.wait([
      for (final key in {keywords, query.title, _alternateKeywords(keywords)})
        _search('/cloudsearch', key),
    ]);
    for (final track in cloudResults.nonNulls.expand((items) => items)) {
      tracks.update(
        track.id,
        (old) => old.withDetails(track),
        ifAbsent: () => track,
      );
    }

    final ranked = [
      for (final track in tracks.values)
        (id: track.id, priority: matcher.detailPriority(track)),
    ]..sort((a, b) => b.priority.compareTo(a.priority));
    final detailIds = {
      ...aliasIds,
      ...ranked.map((track) => track.id),
    }.take(12).toList();
    var detailSucceeded = false;
    if (detailIds.isNotEmpty) {
      final details = await _get('/song/detail', {'ids': detailIds.join(',')});
      detailSucceeded = details?['songs'] is List;
      for (final track in _tracks(details?['songs'])) {
        tracks.update(
          track.id,
          (old) => old.withDetails(track),
          ifAbsent: () => track,
        );
      }
    }

    if (primary == null &&
        cloudResults.every((page) => page == null) &&
        !detailSucceeded) {
      throw const FormatException('No usable upstream search response');
    }
    return matcher.best(tracks.values)?.id;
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

  Future<List<_Track>?> _search(String path, String keywords) async {
    final response = await _get(path, {
      'keywords': keywords,
      'type': '1',
      'limit': '24',
    });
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
  ) async {
    final url = Uri.parse('$_upstream$path').replace(queryParameters: query);
    try {
      final response = await HttpsUtils().get(host: url.toString(), timeout: 3);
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

typedef _Recording = ({
  String title,
  String artistIds,
  num durationMs,
  Record audio,
});

class _Track {
  _Track(
    this.id,
    this.titles,
    this.artists,
    this.albums,
    this.duration,
    this.recording,
    this.popularity,
  );

  final int id;
  final Set<String> titles;
  final Set<String> artists;
  final Set<String> albums;
  final double? duration;
  final _Recording? recording;
  final num? popularity;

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
      _recording(song, name, artists, duration),
      popularity is num && popularity.isFinite ? popularity : null,
    );
  }

  static _Recording? _recording(
    Map song,
    String title,
    List<Map> artists,
    num? duration,
  ) {
    if (duration == null || artists.isEmpty) return null;
    final ids = artists.map((artist) => artist['id']).whereType<int>().toList();
    if (ids.length != artists.length || ids.any((id) => id <= 0)) return null;
    ids.sort();

    final audio = _audioSignature(song);
    if (audio == null) return null;
    return (
      title: title,
      artistIds: ids.join(','),
      durationMs: duration,
      audio: audio,
    );
  }

  static Record? _audioSignature(Map song) {
    final legacy = song['hMusic'];
    final fileId = legacy is Map ? legacy['id'] : null;
    if (fileId is int && fileId > 0) return (fileId: fileId);

    // Current song detail omits the file ID. Require matching lossless size
    // and encoded audio measurements in addition to the exact metadata.
    final high = song['h'];
    final lossless = song['sq'];
    if (high is! Map || lossless is! Map) return null;
    final bytes = high['size'];
    final volume = high['vd'];
    final losslessBytes = lossless['size'];
    if (bytes is! int ||
        bytes <= 0 ||
        losslessBytes is! int ||
        losslessBytes <= 0 ||
        volume is! num ||
        !volume.isFinite ||
        volume == 0) {
      return null;
    }
    return (bytes: bytes, volume: volume, losslessBytes: losslessBytes);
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

enum _Version { live, remix, acoustic, instrumental, cover, remaster, demo }

final _bracketSuffix = RegExp(
  r'\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^】]*)】|\s[-–—]\s(.+))\s*$',
);
final _editionSuffix = RegExp(
  r'\s*([现現][场場]版|演唱[会會]版|混音版|翻唱版|伴奏版|[纯純]音[乐樂]版|不插[电電]版|重[制製]版|小[样樣]版|ライブ版|라이브 버전)\s*$',
);
final _liveAlbum = RegExp(r'^live (?:at|in|from)\b|演唱会|现场录音');
final _liveLocation = RegExp(r'^live (?:at|in|from)\s+(.+)$');
final _editionNames = <_Version, RegExp>{
  _Version.live: RegExp(r'^(?:live\b|[0-9]{4}\s+live\b|现场|演唱会|ライブ|라이브)'),
  _Version.remix: RegExp(r'\bremix\b|混音|リミックス|리믹스'),
  _Version.acoustic: RegExp(r'\bacoustic\b|不插电|アコースティック|어쿠스틱'),
  _Version.instrumental: RegExp(r'\binstrumental\b|伴奏|纯音乐|インスト|반주'),
  _Version.cover: RegExp(r'\bcover\b|翻唱|カバー|커버'),
  _Version.remaster: RegExp(r'\bremaster(?:ed)?\b|重制|リマスター|리마스터'),
  _Version.demo: RegExp(r'\bdemo\b|小样|デモ|데모'),
};

class _Title {
  _Title(String source) {
    final normalized = unicode.nfkc(source).toLowerCase();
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
    name = version == null
        ? complete
        : _Name(normalized.substring(0, suffix!.start));
  }

  late final _Name complete;
  late final _Name name;
  late final _Version? version;
  late final _Name? liveLocation;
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
          .split(RegExp(r'[/,，;；、]|\s+&\s+'))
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
  _Name get title => _title.name;

  int _titleScore(_Track track) {
    final primary = _Title(track.titles.first);
    final album = track.albums.firstOrNull ?? '';
    final primaryVersion = primary.version ?? _albumVersion(album);
    if (primaryVersion != null && primaryVersion != _version) return 0;
    final locationHint = _locationHint;
    var best = 0;
    for (final name in track.titles) {
      final isPrimary = name == track.titles.first;
      final candidate = isPrimary ? primary : _Title(name);
      final version = candidate.version ?? primaryVersion;
      if (version != _version) continue;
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
          strength * 3 + (isPrimary ? 1 : 0) + (exactEdition ? 2 : 0),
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

  int detailPriority(_Track track) =>
      _titleScore(track) + _artistScore(track) * 3;

  ({int id, bool confident})? best(Iterable<_Track> tracks) {
    final bestTracks = <({_Track track, bool confident})>[];
    var bestScore = 0;
    for (final track in tracks) {
      final title = _titleScore(track);
      final artist = _artistScore(track);
      if (title == 0 || (query.artist.isNotEmpty && artist == 0)) continue;
      final album = _album.bestMatch(track.albums);
      final inputDuration = query.duration;
      final trackDuration = track.duration;
      final difference = inputDuration != null && trackDuration != null
          ? (inputDuration - trackDuration).abs()
          : null;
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
        confident:
            title >= 9 &&
            artist == 3 &&
            (query.album.isEmpty || album >= 2) &&
            (inputDuration == null || (difference != null && difference <= 5)),
      ));
    }
    if (bestTracks.isEmpty) return null;
    var winner = bestTracks.first;
    final recording = winner.track.recording;
    for (final candidate in bestTracks.skip(1)) {
      if (recording == null || candidate.track.recording != recording) {
        return null;
      }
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
