part of 'song_lookup.dart';

final _containsKana = RegExp(r'[\u3041-\u30ff]');
final _containsHangul = RegExp(r'[\uac00-\ud7a3]');
final _punctuation = RegExp(r'[\p{P}\p{Z}\s]+', unicode: true);
final _latinMarks = RegExp(r'[\u0300-\u036f]');
final _bilingualArtist = RegExp(
  r'^([\u3400-\u9fff\uac00-\ud7a3]{2,})\s*([A-Za-z][A-Za-z .!\x27-]+)$',
);
final _parentheticalArtist = RegExp(r'^(.+?)\s*\(([^()]+)\)$');
final _trailingCredit = RegExp(r'\s*\[([^\[\]]+)\]\s*$');
final _creditWords = RegExp(r'[\p{L}\p{N}]+', unicode: true);
final _leadingAlbumNumber = RegExp(
  r'^([一二三四五六七八九]?十[一二三四五六七八九]?)(?=[\u3400-\u9fff])',
);
final _translatedAlbumSuffix = RegExp(
  r'\s*\(([\u3400-\u9fff][\u3400-\u9fff\s·]+)\)\s*$',
);
final _albumTitleBoundary = RegExp(r'^[\s:/–—-]');
const _kana = KanaKit();
const _titleWeight = 35;
const _artistWeight = 30;
const _durationWeight = 30;
const _albumWeight = 5;

Iterable<String> _artistNames(String value) sync* {
  final name = unicode.nfkc(value).trim();
  if (name.isEmpty) return;
  yield name;
  final extra =
      _parentheticalArtist.firstMatch(name) ??
      _bilingualArtist.firstMatch(name);
  if (extra != null) {
    yield extra.group(1)!.trim();
    yield extra.group(2)!.trim();
  }
}

String _searchTitle(SongQuery query) {
  final credit = _trailingCredit.firstMatch(query.title);
  if (credit == null || query.artist.isEmpty) return query.title;
  final name = credit.group(1)!;
  final artist = _Name(query.artist);
  final words = _creditWords
      .allMatches(name.toLowerCase())
      .map((m) => m[0]!)
      .toList();
  final compact = _Name._fold(query.artist.toLowerCase());
  // A named subunit can share a distinctive multiword prefix with its group.
  final sameGroup =
      words.length >= 3 &&
      compact.startsWith(words.take(words.length - 1).join());
  return artist.matches(_Name(name)) >= 2 || sameGroup
      ? query.title.substring(0, credit.start).trimRight()
      : query.title;
}

String _albumText(String name) =>
    unicode.nfkc(name).replaceFirstMapped(_leadingAlbumNumber, (match) {
      const digits = '〇一二三四五六七八九';
      final parts = match[0]!.split('十');
      final tens = parts.first.isEmpty ? 1 : digits.indexOf(parts.first);
      final units = parts.last.isEmpty ? 0 : digits.indexOf(parts.last);
      return '${10 * tens + units}';
    });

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
    }
    if (_containsHangul.hasMatch(kana)) {
      keys.putIfAbsent(_fold(hangulRomainze(kana)), () => 1);
    }
    // Mixed-script names need each applicable form, not just the first script.
    if (ChineseHelper.containsChinese(kana)) {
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

  double titleSimilarity(_Name other) {
    final strength = matches(other);
    if (strength > 0) return _nameSimilarity(strength);
    if (keys.isEmpty || other.keys.isEmpty) return 0;
    final left = keys.keys.first.runes.toList();
    final right = other.keys.keys.first.runes.toList();
    final length = math.max(left.length, right.length);
    if (math.min(left.length, right.length) < 4 ||
        length > 128 ||
        (left.length - right.length).abs() > math.max(1, length * .2)) {
      return 0;
    }
    var previous = List.generate(right.length + 1, (index) => index);
    for (var a = 0; a < left.length; a++) {
      final row = <int>[a + 1];
      for (var b = 0; b < right.length; b++) {
        row.add(
          math.min(
            math.min(row.last + 1, previous[b + 1] + 1),
            previous[b] + (left[a] == right[b] ? 0 : 1),
          ),
        );
      }
      previous = row;
    }
    return 1 - previous.last / length;
  }
}

double _nameSimilarity(int strength) => switch (strength) {
  3 => 1,
  2 => .97,
  1 => .88,
  _ => 0,
};

enum _Version {
  live,
  remix,
  acoustic,
  instrumental,
  cover,
  rerecording,
  remaster,
  demo,
  radio,
  spedUp,
  slowed,
  drumless,
}

final _bracketSuffix = RegExp(
  r'\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^】]*)】)\s*$',
);
final _dashSuffix = RegExp(r'\s[-–—]\s+((?:(?!\s[-–—]\s)[^\[\]()【】])+)\s*$');
final _editionSuffix = RegExp(
  r'\s*([现現][场場]版|演唱[会會]版|混音版|翻唱版|伴奏版|[纯純]音[乐樂]版|不插[电電]版|重[制製]版|小[样樣]版|ライブ版|라이브 버전|\bradio edit|\bsped[ -]up(?: version)?|\bslowed(?:[ -]down)?(?: version)?)\s*$',
);
final _liveAlbum = RegExp(r'^live (?:at|in|from)\b|\blive lounge\b|演唱会|现场录音');
final _karaokeAlbum = RegExp(r'\bkaraoke\b|カラオケ|伴奏合集');
final _liveLocation = RegExp(r'^live (?:at|in|from)\s+(.+)$');
final _year = RegExp(r'\b(?:19|20)\d{2}\b');
final _guestCredit = RegExp(
  r'\s*(?:\((?:feat\.?|ft\.?|featuring)\s+[^()]+\)|\[(?:feat\.?|ft\.?|featuring)\s+[^\[\]]+\])\s*$',
);
final _explicitArtistSeparators = RegExp(
  r'[;、|•●∙‧▪×\r\n]|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?)\s+',
  caseSensitive: false,
);
final _artistSeparators = RegExp(
  '${_explicitArtistSeparators.pattern}|'
  r'[/,]|\s+(?:[&+·・]|and|x)\s+',
  caseSensitive: false,
);

List<List<String>> _splitArtists(String value, RegExp separators) => value
    .split(separators)
    .map((part) => _artistNames(part).toList())
    .where((names) => names.isNotEmpty)
    .toList();

Iterable<String> _artistCreditForms(String name) sync* {
  yield name;
  yield unicode.nfkc(name).replaceAll(_artistSeparators, ' ').trim();
}

// Version names share one vocabulary for titles and provider release metadata.
const _versionAliases = <_Version, List<String>>{
  _Version.live: ['live', '现场', '演唱会', 'ライブ', '라이브'],
  _Version.remix: ['remix', 'mix', '混音', 'リミックス', '리믹스'],
  _Version.acoustic: ['acoustic', 'unplugged', '不插电', 'アコースティック', '어쿠스틱'],
  _Version.instrumental: [
    'instrumental',
    'karaoke',
    '伴奏',
    '纯音乐',
    '钢琴版',
    'インスト',
    'カラオケ',
    '반주',
  ],
  _Version.cover: ['cover', '翻唱', 'カバー', '커버'],
  _Version.rerecording: [
    're recorded',
    'rerecorded',
    're recording',
    'rerecording',
  ],
  _Version.remaster: ['remaster', 'remastered', '重制', 'リマスター', '리마스터'],
  _Version.demo: ['demo', '小样', 'デモ', '데모'],
  _Version.radio: ['radio edit', 'radio version', '电台剪辑', '电台版'],
  _Version.spedUp: ['sped up', '加速版'],
  _Version.slowed: ['slowed', '慢速版', '降速版'],
  _Version.drumless: ['drumless'],
};
final _latinAlias = RegExp(r'^[a-z ]+$');
final _possessiveVersion = RegExp(
  r"^[\p{L}\p{M}]+['’]s version$",
  unicode: true,
);
const _versionFiller = {'version', 'edition', '版'};

String _labelText(String source) => ChineseHelper.convertToSimplifiedChinese(
  unicode.nfkc(source).toLowerCase(),
);

({_Version kind, String detail})? _versionLabel(String source) {
  final text = _labelText(source);
  final words = _creditWords.allMatches(text).map((word) => word[0]!).join(' ');
  final year = _year.firstMatch(words);
  final leading = year?.start == 0
      ? words.substring(year!.end).trimLeft()
      : words;
  for (final entry in _versionAliases.entries) {
    for (final alias in entry.value) {
      final latin = _latinAlias.hasMatch(alias);
      final matches = latin
          ? ' $words '.contains(' $alias ')
          : text.contains(alias);
      if (!matches) continue;
      if (entry.key == _Version.live &&
          !(latin
              ? leading == alias || leading.startsWith('$alias ')
              : text.startsWith(alias))) {
        continue;
      }
      return (
        kind: entry.key,
        detail: (latin ? words : text).replaceFirst(alias, '').trim(),
      );
    }
  }
  if (_possessiveVersion.hasMatch(text)) {
    return (kind: _Version.rerecording, detail: '');
  }
  return null;
}

enum _ContentRating { clean, explicit }

const _ratingAliases = {
  'clean': _ContentRating.clean,
  'censored': _ContentRating.clean,
  'explicit': _ContentRating.explicit,
  'uncensored': _ContentRating.explicit,
};
const _ratingFiller = {'version', 'edit', 'lyrics'};

_ContentRating? _ratingLabel(String source) {
  final words = _creditWords
      .allMatches(_labelText(source))
      .map((word) => word[0]!)
      .toList();
  while (words.isNotEmpty && _ratingFiller.contains(words.last)) {
    words.removeLast();
  }
  return _ratingAliases[words.join(' ')];
}

class _Title {
  _Title(String source) {
    final normalized = unicode
        .nfkc(source)
        .toLowerCase()
        .replaceFirst(_guestCredit, '')
        .trimRight();
    complete = _Name(normalized);
    var stem = normalized;
    final labels = <String>[];
    final nonRatingLabels = <String>[];
    qualifiers = {};
    while (true) {
      final suffix =
          _bracketSuffix.firstMatch(stem) ??
          _dashSuffix.firstMatch(stem) ??
          _editionSuffix.firstMatch(stem);
      if (suffix == null || suffix.start == 0) break;
      final label = suffix
          .groups(List.generate(suffix.groupCount, (i) => i + 1))
          .nonNulls
          .first
          .trim();
      final simplified = ChineseHelper.convertToSimplifiedChinese(label);
      final rating = _ratingLabel(simplified);
      if (rating != null) {
        contentRating ??= rating;
      } else {
        final edition = _versionLabel(simplified);
        final rawLabel = suffix[0]!;
        nonRatingLabels.add(rawLabel);
        if (edition == null) {
          labels.add(rawLabel);
          final qualifier = _Name(label).keys.keys.firstOrNull;
          if (qualifier != null) qualifiers.add(qualifier);
        } else {
          ({_Version kind, String detail})? attribute = edition;
          var remaining = simplified;
          while (attribute != null) {
            versions.add(attribute.kind);
            years[attribute.kind] ??= _year.firstMatch(remaining)?.group(0);
            liveLocation ??= _location(remaining);
            if (attribute.detail == remaining) break;
            remaining = attribute.detail;
            attribute = _versionLabel(remaining);
          }
          if (versions.contains(_Version.live)) {
            liveLocation = _location('live $remaining') ?? liveLocation;
          }
          if (edition.kind == _Version.remix ||
              edition.kind == _Version.remaster) {
            final detail = _Name(
              _creditWords
                  .allMatches(remaining)
                  .map((word) => word[0]!)
                  .where((word) => !_versionFiller.contains(word))
                  .join(' '),
            );
            if (detail.keys.isNotEmpty) editionDetail = detail;
          }
        }
      }
      stem = stem.substring(0, suffix.start).trimRight();
    }
    baseText = stem;
    base = _Name(stem);
    name = _Name(stem + labels.reversed.join());
    withoutRating = stem + nonRatingLabels.reversed.join();
  }

  late final _Name complete;
  late final _Name name;
  late final _Name base;
  late final String baseText;
  late final String withoutRating;
  late final Set<String> qualifiers;
  bool get hasQualifier => qualifiers.isNotEmpty;
  final versions = <_Version>{};
  _Version? get version => _Version.values.where(versions.contains).firstOrNull;
  _ContentRating? contentRating;
  _Name? liveLocation;
  final years = <_Version, String?>{};
  String? get year => years[version];
  _Name? editionDetail;

  bool canCompareBase(_Title other) =>
      qualifiers.length != other.qualifiers.length &&
      (qualifiers.containsAll(other.qualifiers) ||
          other.qualifiers.containsAll(qualifiers)) &&
      base.matches(other.base) >= 2;

  bool hasSameQualifiers(_Title other) =>
      qualifiers.length == other.qualifiers.length &&
      qualifiers.containsAll(other.qualifiers);

  bool ratingConflictsWith(_Title other) =>
      contentRating != null &&
      other.contentRating != null &&
      contentRating != other.contentRating;
}

_Version? _albumVersion(String source, _Title title) {
  if (title.version != null || source.isEmpty) return title.version;
  final normalized = ChineseHelper.convertToSimplifiedChinese(
    unicode.nfkc(source).toLowerCase(),
  );
  if (_liveAlbum.hasMatch(normalized)) return _Version.live;
  if (_karaokeAlbum.hasMatch(normalized)) return _Version.instrumental;
  return null;
}

_Name? _location(String text) {
  final location = _liveLocation.firstMatch(text)?.group(1);
  return location == null ? null : _Name(location);
}

typedef _Candidate = ({
  _Track track,
  double score,
  double title,
  double artist,
  int album,
  double? durationDifference,
  bool albumVersionFallback,
});
typedef _Match = ({
  List<_Candidate> candidates,
  bool confident,
  bool needsCatalog,
  String reason,
  List<_Candidate> leaders,
});

class _Matcher {
  _Matcher(this.query)
    : searchTitle = _searchTitle(query),
      _albumTitle = _Title(_albumText(query.album));

  final SongQuery query;
  final String searchTitle;
  late final _Title _title = _Title(searchTitle);
  final _Title _albumTitle;
  late final _artistCredit = unicode.nfkc(query.artist).trim();
  late final _explicitArtists = _splitArtists(
    _artistCredit,
    _explicitArtistSeparators,
  );
  late final _artistParts = _explicitArtists.length > 1
      ? _explicitArtists
      : _splitArtists(_artistCredit, _artistSeparators);
  late final _literalArtists = _artistNames(
    _artistCredit,
  ).expand(_artistCreditForms).map(_Name.new).toList();
  final _searchRanks = <int, int>{};
  int? resolvedArtist;
  void noteSearch(List<_Track> tracks) {
    for (final (rank, track) in tracks.indexed) {
      _searchRanks.update(
        track.id,
        (old) => math.min(old, rank),
        ifAbsent: () => rank,
      );
    }
  }

  late final _normalizedAlbum = unicode.nfkc(query.album).toLowerCase().trim();
  late final _translatedAlbum = _translatedAlbumSuffix.firstMatch(
    _normalizedAlbum,
  );

  int _directAlbumMatch(_Track track) => track.albumTitles.fold(
    0,
    (best, title) =>
        math.max(best, _albumTitle.complete.matches(title.complete)),
  );

  int _albumMatch(_Track track, double title, double artist) {
    final direct = _directAlbumMatch(track);
    if (direct >= 2) return direct;
    final actual = track.albumInfo;
    if (title >= .96 &&
        artist >= .93 &&
        _version == _trackVersion(track) &&
        !_albumTitle.ratingConflictsWith(actual)) {
      if (_albumTitle.name.matches(actual.name) >= 2 ||
          (_albumTitle.canCompareBase(actual) &&
              (_durationDifference(track) ?? double.infinity) <= 2)) {
        return 2;
      }
    }
    final translation = _translatedAlbum;
    if (direct >= 2 || translation == null || _albumTitle.version != null) {
      return direct;
    }

    // Recognize a shortened bilingual album label only when the catalog song
    // confirms both halves. A generic album prefix alone is too weak.
    final shortName = _normalizedAlbum
        .substring(0, translation.start)
        .trimRight();
    if (_Name(shortName).matches(track.titleInfo.first.name) < 2 ||
        _Name(translation[1]!).bestMatch(track.titles) < 2) {
      return direct;
    }
    final album = unicode
        .nfkc(track.albums.firstOrNull ?? '')
        .toLowerCase()
        .trim();
    return album == shortName ||
            (album.startsWith(shortName) &&
                _albumTitleBoundary.hasMatch(album.substring(shortName.length)))
        ? 2
        : direct;
  }

  String get leadArtist =>
      _artistParts.firstOrNull?.skip(1).firstOrNull ??
      _artistParts.firstOrNull?.first ??
      '';
  String get catalogArtist =>
      _artistParts.length > 1 && _explicitArtists.length < 2
      ? _artistCredit
      : leadArtist;
  String? get creditSearchKeywords => _artistParts.length > 1
      ? '$searchTitle ${_artistParts.map((names) => names.first).join(' ')}'
      : null;
  late final _Version? _albumVersionHint = _albumVersion(
    query.album,
    _albumTitle,
  );
  late final _Version? _version = _Version.values
      .where(
        {
          ..._title.versions,
          ..._albumTitle.versions,
          ?_albumVersionHint,
        }.contains,
      )
      .firstOrNull;
  late final _ContentRating? _rating =
      _title.contentRating ?? _albumTitle.contentRating;
  late final _Name? _locationHint =
      _title.liveLocation ??
      _albumTitle.liveLocation ??
      _location(_albumTitle.baseText);
  _Name get title => _title.name;
  String? get relaxedSearchTitle {
    if (_title.contentRating != null) return _title.withoutRating;
    return _title.hasQualifier && _version == null ? _title.baseText : null;
  }

  String get radioKeywords => _title.version == _Version.radio
      ? '$searchTitle $leadArtist'.trim()
      : '$searchTitle (Radio Edit) $leadArtist'.trim();

  bool radioSearchUseful(Iterable<_Track> tracks) {
    if (_version == _Version.radio) return true;
    final duration = query.duration;
    return _version == null &&
        duration != null &&
        query.artist.isNotEmpty &&
        tracks.any(
          (track) =>
              (track.duration ?? 0) - duration >= 45 &&
              _titleScore(track) >= .94 &&
              _artistScore(track) >= .9,
        );
  }

  bool _sameNamedRelease(_Track track) =>
      _albumTitle.complete.matches(track.albumInfo.complete) >= 2;

  _Version? _trackVersion(_Track track) =>
      track.version ?? (_sameNamedRelease(track) ? _albumVersionHint : null);

  bool _canRelaxAlbumVersion(_Track track, double artist) =>
      _title.version == null &&
      _albumVersionHint != null &&
      _trackVersion(track) == null &&
      artist >= .97 &&
      (_durationDifference(track) ?? double.infinity) <= 2 &&
      _title.name.matches(track.titleInfo.first.name) >= 2;

  double _titleScore(
    _Track track, {
    double artist = 0,
    bool albumVersionFallback = false,
  }) {
    final primary = track.titleInfo.first;
    final albumTitle = track.albumInfo;
    final primaryVersion = _trackVersion(track);
    final wantedAttributes = {
      ..._albumTitle.versions,
      ..._title.versions,
      ?_albumVersionHint,
    };
    final actualAttributes = {
      ...track.versions,
      if (_sameNamedRelease(track)) ?_albumVersionHint,
    };
    if (!albumVersionFallback && wantedAttributes.isNotEmpty) {
      if (!actualAttributes.containsAll(wantedAttributes)) return 0;
      if (!wantedAttributes.containsAll(actualAttributes) &&
          (_title.versions.isNotEmpty ||
              actualAttributes
                  .difference(wantedAttributes)
                  .any((attribute) => attribute != _Version.acoustic) ||
              (_durationDifference(track) ?? double.infinity) > 2)) {
        return 0;
      }
    }
    if (_rating != null && track.rating != null && _rating != track.rating) {
      return 0;
    }
    final difference = _durationDifference(track);
    final isNearbyRadio =
        _version == null &&
        primaryVersion == _Version.radio &&
        difference != null &&
        difference <= 5;
    final acousticOnLiveRelease =
        _title.version == null &&
        _albumVersionHint == _Version.live &&
        primaryVersion == _Version.acoustic &&
        _sameNamedRelease(track) &&
        difference != null &&
        difference <= 2;
    final wantedVersion = albumVersionFallback
        ? null
        : isNearbyRadio || acousticOnLiveRelease
        ? primaryVersion
        : _version;
    if (wantedAttributes.isEmpty &&
        primaryVersion != null &&
        primaryVersion != wantedVersion) {
      return 0;
    }
    final detail = albumVersionFallback
        ? null
        : _title.editionDetail ??
              (_albumTitle.version == wantedVersion
                  ? _albumTitle.editionDetail
                  : null);
    final year =
        _title.years[_Version.live] ??
        _albumTitle.years[_Version.live] ??
        (_version == _Version.live
            ? _year.firstMatch(_albumTitle.baseText)?.group(0)
            : null);
    final locationHint = albumVersionFallback ? null : _locationHint;
    var best = 0.0;
    for (final (index, candidate) in track.titleInfo.indexed) {
      final isPrimary = index == 0;
      final version = candidate.version ?? primaryVersion;
      if ((wantedAttributes.isEmpty && version != wantedVersion) ||
          _title.ratingConflictsWith(candidate) ||
          _albumTitle.ratingConflictsWith(candidate)) {
        continue;
      }
      if (detail != null) {
        final label =
            primary.editionDetail ??
            candidate.editionDetail ??
            albumTitle.editionDetail;
        if (label == null || detail.matches(label) < 2) continue;
      }
      if (wantedVersion == _Version.live &&
          year != null &&
          year != (candidate.year ?? track.liveYear)) {
        continue;
      }
      if (locationHint != null) {
        final location = candidate.liveLocation ?? track.liveLocation;
        if (location == null || locationHint.matches(location) == 0) continue;
      }
      final direct = title.matches(candidate.name);
      final canUseBase =
          _title.canCompareBase(candidate) &&
          artist >= .93 &&
          difference != null &&
          difference <= 2 &&
          _directAlbumMatch(track) >= 2;
      final strength = direct > 0
          ? _nameSimilarity(direct)
          : canUseBase
          ? .96
          : _title.hasSameQualifiers(candidate)
          ? title.titleSimilarity(candidate.name)
          : 0.0;
      best = math.max(best, isPrimary ? strength : strength * .98);
    }
    return best;
  }

  double _artistScore(_Track track) {
    if (_artistParts.isEmpty) return 0;
    final credits = track.artistNames;
    final lead = resolvedArtist;
    if (lead != null && track.hasArtistIds && !track.artistIds.contains(lead)) {
      return 0;
    }
    // Resolve the entire official artist name before interpreting punctuation
    // as a collaboration (for example AC/DC or a group name containing &).
    final whole = _literalArtists.fold(
      0,
      (strength, name) => math.max(strength, name.bestMatch(credits)),
    );
    if (whole > 0) {
      final extraCredits =
          track.artistCreditCount > math.max(1, _explicitArtists.length);
      return _nameSimilarity(whole) * (extraCredits ? .92 : 1);
    }
    final scores = _artistParts
        .map(
          (names) => names
              .map((name) => _nameSimilarity(_Name(name).bestMatch(credits)))
              .reduce(math.max),
        )
        .toList();
    final primary = lead != null && track.artistIds.contains(lead)
        ? 1.0
        : scores.first;
    if (primary == 0) return 0;
    final missingGuests = scores.skip(1).where((score) => score < .85).length;
    if (missingGuests == 0) {
      final complete = scores.skip(1).fold(primary, math.min);
      return complete * (track.artistCreditCount > scores.length ? .92 : 1);
    }
    if (_explicitArtists.length < 2 && missingGuests == scores.length - 1) {
      return 0;
    }
    return primary * .92;
  }

  double? _durationDifference(_Track track) {
    final input = query.duration;
    final duration = track.duration;
    return input == null || duration == null ? null : (input - duration).abs();
  }

  List<int> detailOrder(Iterable<_Track> tracks) {
    final priorities = {
      for (final track in tracks) track: _detailPriority(track),
    };
    final ranked = priorities.keys.toList()
      ..sort((a, b) {
        final score = priorities[b]!.compareTo(priorities[a]!);
        return score == 0 ? _compareCatalogOrder(a, b) : score;
      });
    if (ranked.length <= 24) return ranked.map((track) => track.id).toList();
    final groups = _groupRecordings(ranked, (track) => track);
    return [
      for (final group in groups) group.first.id,
      for (final group in groups) ...group.skip(1).map((track) => track.id),
    ];
  }

  double _detailPriority(_Track track) {
    final artist = _artistScore(track);
    final title = _titleScore(
      track,
      artist: artist,
      albumVersionFallback: _canRelaxAlbumVersion(track, artist),
    );
    return title * _titleWeight +
        artist * _artistWeight +
        _nameSimilarity(_albumMatch(track, title, artist)) * _albumWeight +
        _durationScore(track) * _durationWeight;
  }

  double? _durationResidual(_Track track) {
    final input = query.duration;
    final duration = track.duration;
    if (input == null || duration == null) return null;
    // An integer may have been rounded or truncated by the client.
    final precision = input == input.roundToDouble()
        ? (duration < input ? .5 : 1.0)
        : .15;
    return math.max(0.0, (input - duration).abs() - precision);
  }

  double _durationScore(_Track track) {
    final difference = _durationResidual(track);
    if (difference == null) return 0;
    return math.exp(-math.pow(difference / 6, 2));
  }

  _Candidate? _score(_Track track) {
    final artist = _artistScore(track);
    final albumVersionFallback = _canRelaxAlbumVersion(track, artist);
    final title = _titleScore(
      track,
      artist: artist,
      albumVersionFallback: albumVersionFallback,
    );
    final hasArtist = _artistParts.isNotEmpty;
    if (title < (hasArtist ? .85 : .97) || (hasArtist && artist < .86)) {
      return null;
    }
    final album = _albumMatch(track, title, artist);
    final difference = _durationDifference(track);
    final input = query.duration;
    final recognizedName = track.titleInfo.any(
      (candidate) => _title.name.matches(candidate.name) > 0,
    );
    if (title < .94 &&
        !recognizedName &&
        (artist < .97 || (difference ?? double.infinity) > 2)) {
      return null;
    }
    if (_albumTitle.hasQualifier &&
        album < 2 &&
        _albumTitle.base.matches(track.albumInfo.base) >= 2) {
      return null;
    }
    if (difference != null && difference > math.max(12, input! * .08)) {
      return null;
    }
    if (input != null &&
        difference == null &&
        (title < .96 ||
            artist < .96 ||
            (query.album.isNotEmpty && album < 2))) {
      return null;
    }

    final weight =
        _titleWeight +
        (hasArtist ? _artistWeight : 0) +
        (input != null ? _durationWeight : 0) +
        (query.album.isEmpty ? 0 : _albumWeight);
    final points =
        _titleWeight * title +
        _artistWeight * artist +
        // A missing upstream length is weaker than a match. Exact title,
        // artist and album can still establish a qualified candidate.
        _durationWeight *
            (input != null && difference == null ? .5 : _durationScore(track)) +
        _albumWeight * _nameSimilarity(album);
    final trackTitle = track.titleInfo.first;
    final trackAlbum = track.albumInfo;
    final dedicatedRadioSingle =
        trackTitle.version == _Version.radio &&
        trackAlbum.version == _Version.radio &&
        trackAlbum.name.matches(trackTitle.name) >= 2;
    final explicitTitleVersion =
        _title.version != null && _title.version == trackTitle.version;
    final versionEvidence =
        explicitTitleVersion ||
            (dedicatedRadioSingle && album < 2 && _version == null)
        ? 4
        : 0;
    final ratingEvidence = _rating != null && _rating == track.rating ? 3 : 0;
    final lengthEvidence =
        title >= .97 && artist >= .97 && _durationResidual(track) == 0 ? 3 : 0;
    final labelEvidence =
        (_title.hasQualifier &&
                _title.complete.matches(trackTitle.complete) >= 2) ||
            ((_albumTitle.hasQualifier || _albumVersionHint != null) &&
                album == 3)
        ? 3
        : 0;
    final score =
        points / weight * 100 +
        versionEvidence +
        ratingEvidence +
        lengthEvidence +
        labelEvidence;
    if (score < 82) return null;
    return (
      track: track,
      score: score,
      title: title,
      artist: artist,
      album: album,
      durationDifference: difference,
      albumVersionFallback: albumVersionFallback,
    );
  }

  bool _sameCommentGroup(_Track first, _Track other) {
    final version = _trackVersion(first);
    if (version != _trackVersion(other) ||
        first.versions.length != other.versions.length ||
        !first.versions.containsAll(other.versions)) {
      return false;
    }
    final a = first.titleInfo.first;
    final b = other.titleInfo.first;
    final firstLabel = a.editionDetail ?? first.albumInfo.editionDetail;
    final otherLabel = b.editionDetail ?? other.albumInfo.editionDetail;
    final firstLocation = first.liveLocation;
    final otherLocation = other.liveLocation;
    final firstYear = first.liveYear;
    final otherYear = other.liveYear;
    if (firstLabel != null &&
        otherLabel != null &&
        firstLabel.matches(otherLabel) < 2) {
      return false;
    }
    if (version == _Version.live &&
        ((firstLocation != null &&
                otherLocation != null &&
                firstLocation.matches(otherLocation) < 2) ||
            (firstYear != null &&
                otherYear != null &&
                firstYear != otherYear))) {
      return false;
    }
    if (first.rating != null &&
        other.rating != null &&
        first.rating != other.rating) {
      return false;
    }
    final firstRecording = first.recording;
    final otherRecording = other.recording;
    if (firstRecording != null && firstRecording == otherRecording) return true;
    final firstAlbum = first.albumInfo;
    final otherAlbum = other.albumInfo;
    if (firstAlbum.hasQualifier &&
        otherAlbum.hasQualifier &&
        firstAlbum.base.matches(otherAlbum.base) >= 2 &&
        !firstAlbum.hasSameQualifiers(otherAlbum) &&
        !firstAlbum.canCompareBase(otherAlbum)) {
      return false;
    }
    if (first.artistIds.isEmpty ||
        first.artistIds.length != other.artistIds.length ||
        !first.artistIds.containsAll(other.artistIds)) {
      return false;
    }
    if (firstRecording != null &&
        otherRecording != null &&
        firstRecording.audio == otherRecording.audio &&
        firstRecording.durationMs == otherRecording.durationMs &&
        a.canCompareBase(b)) {
      return true;
    }
    if (first.rating != other.rating || a.name.matches(b.name) < 2) {
      return false;
    }
    // Synonyms describe the same version. Named mixes and other qualifiers
    // must still agree before entries can share a comment source.
    if (version != null &&
        version != _Version.radio &&
        (!a.hasSameQualifiers(b) ||
            (firstLabel == null) != (otherLabel == null))) {
      return false;
    }
    if (version == _Version.live &&
        (firstLocation == null || otherLocation == null) &&
        first.albumInfo.complete.matches(other.albumInfo.complete) < 2) {
      return false;
    }
    final firstDuration = first.duration;
    final otherDuration = other.duration;
    if (firstDuration == null || otherDuration == null) return false;
    final durationGap = (firstDuration - otherDuration).abs();
    if (durationGap > 1.5) return false;
    final sameAlbum = firstAlbum.name.matches(otherAlbum.name) >= 2;
    if (sameAlbum &&
        first.releaseSlot != null &&
        other.releaseSlot != null &&
        first.releaseSlot != other.releaseSlot) {
      return false;
    }
    if (first.rightsHolder != null &&
        first.rightsHolder == other.rightsHolder) {
      return true;
    }

    // Studio duplicates can have incomplete or inconsistent rights metadata.
    final compatibleDuration = query.duration == null
        ? durationGap <= .5 &&
              (first.rightsHolder == null || other.rightsHolder == null)
        : (_durationDifference(first) ?? double.infinity) <= 2 &&
              (_durationDifference(other) ?? double.infinity) <= 2;
    return (version == null || version == _Version.radio) &&
        first.identity != null &&
        first.identity!.artistIds == other.identity?.artistIds &&
        compatibleDuration;
  }

  List<List<T>> _groupRecordings<T>(
    List<T> ranked,
    _Track Function(T) trackOf,
  ) {
    final groups = <List<T>>[];
    for (final entry in ranked) {
      // Compare with every member. An incomplete row cannot bridge two
      // conflicting recordings just because it resembles both.
      final group = groups
          .where(
            (group) => group.every(
              (member) => _sameCommentGroup(trackOf(member), trackOf(entry)),
            ),
          )
          .firstOrNull;
      if (group == null) {
        groups.add([entry]);
      } else {
        group.add(entry);
      }
    }
    return groups;
  }

  int _compareCatalogOrder(_Track a, _Track b) {
    final popularity = (b.popularity ?? 0).compareTo(a.popularity ?? 0);
    if (popularity != 0) return popularity;
    final rank = (_searchRanks[a.id] ?? 999).compareTo(
      _searchRanks[b.id] ?? 999,
    );
    return rank != 0 ? rank : a.id.compareTo(b.id);
  }

  final catalogTracks = <int>{};

  bool _canonicalRelease(_Candidate candidate) {
    final track = candidate.track;
    if (candidate.title < .97 ||
        candidate.artist < .9 ||
        track.version != null ||
        track.rating != null) {
      return false;
    }
    if (catalogTracks.contains(track.id)) return true;
    if (track.rightsHolder == null || track.artistIds.isEmpty) return false;
    return track.studioRelease ||
        (track.releaseSlot?.track == 1 &&
            track.albumInfo.name.matches(track.titleInfo.first.name) >= 2);
  }

  _Match best(Iterable<_Track> tracks, {bool allowCatalogPreference = false}) {
    final ranked = tracks.map(_score).nonNulls.toList();
    if (ranked.any(
      (candidate) => candidate.title >= .97 && candidate.artist >= .97,
    )) {
      ranked.removeWhere((candidate) => candidate.title < .94);
    }
    if (_albumVersionHint != null &&
        ranked.any(
          (candidate) =>
              !candidate.albumVersionFallback &&
              (candidate.durationDifference ?? double.infinity) <= 3,
        )) {
      ranked.removeWhere((candidate) => candidate.albumVersionFallback);
    }
    if (_version == null &&
        ranked.any(
          (candidate) =>
              candidate.track.version == null &&
              candidate.title >= .94 &&
              candidate.artist >= .9 &&
              (candidate.durationDifference ?? double.infinity) <= 2,
        ) &&
        !radioSearchUseful(tracks)) {
      ranked.removeWhere(
        (candidate) => candidate.track.version == _Version.radio,
      );
    }
    ranked.sort((a, b) {
      final score = b.score.compareTo(a.score);
      return score == 0 ? _compareCatalogOrder(a.track, b.track) : score;
    });
    if (ranked.isEmpty) {
      final plausible = tracks.where((track) {
        final artist = _artistScore(track);
        return (query.artist.isEmpty || artist >= .86) &&
            _titleScore(track, artist: artist) >= .86;
      }).toList();
      final duration = query.duration;
      final lengthConflict =
          duration != null &&
          plausible.isNotEmpty &&
          plausible.every(
            (track) =>
                (_durationDifference(track) ?? 0) >
                math.max(12, duration * .08),
          );
      final hasMatchingBase = tracks.any(
        (track) =>
            (query.artist.isEmpty || _artistScore(track) >= .86) &&
            _title.base.matches(track.titleInfo.first.base) >= 2,
      );
      return (
        candidates: [],
        confident: false,
        needsCatalog: true,
        reason: lengthConflict
            ? 'duration_mismatch'
            : plausible.isNotEmpty
            ? 'below_threshold'
            : hasMatchingBase
            ? 'version_conflict'
            : 'no_candidate',
        leaders: [],
      );
    }

    final groups = _groupRecordings(ranked, (candidate) => candidate.track);
    final leader = groups.first.first;
    final contenders = [
      groups.first,
      ...groups
          .skip(1)
          .where((group) => leader.score - group.first.score < 2.5),
    ];
    var winner = groups.first;
    var preference = 'matched';
    if (contenders.length > 1) {
      final onlyAlbumFallbacks = contenders.every(
        (group) => group.first.albumVersionFallback,
      );
      final canonical =
          allowCatalogPreference &&
              _rating == null &&
              ((_version == null && query.album.isEmpty) || onlyAlbumFallbacks)
          ? contenders.where((group) => group.any(_canonicalRelease)).toList()
          : const <List<_Candidate>>[];
      if (canonical.length == 1) {
        winner = canonical.single;
        preference = 'catalog_preference';
      } else {
        return (
          candidates: [],
          confident: false,
          needsCatalog: true,
          reason: 'ambiguous_recording',
          leaders: contenders.take(3).map((group) => group.first).toList(),
        );
      }
    }

    final top = winner.first;
    final needsCatalog =
        query.album.isNotEmpty &&
        (top.album < 2 || (_albumTitle.hasQualifier && top.album < 3));
    final confident =
        winner.length == 1 &&
        contenders.length == 1 &&
        (_version == _Version.radio || !radioSearchUseful(tracks)) &&
        !needsCatalog &&
        top.score >= 90 &&
        top.title >= .96 &&
        top.artist >= .9 &&
        (_rating == null || top.track.rating == _rating) &&
        (query.duration == null ||
            (top.durationDifference != null && top.durationDifference! <= 5));
    return (
      candidates: winner,
      confident: confident,
      needsCatalog: needsCatalog,
      reason: top.albumVersionFallback ? 'album_version_fallback' : preference,
      leaders: [top],
    );
  }

  bool hasPlausibleIdentity(Iterable<_Track> tracks) => tracks.any((track) {
    final artist = _artistScore(track);
    return (query.artist.isEmpty || artist >= .86) &&
        _titleScore(track, artist: artist) >= .86;
  });
}
