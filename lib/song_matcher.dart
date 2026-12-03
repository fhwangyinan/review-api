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
    name.replaceFirstMapped(_leadingAlbumNumber, (match) {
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

  double titleSimilarity(_Name other) {
    final strength = matches(other);
    if (strength > 0) return _nameSimilarity(strength);
    if (keys.isEmpty || other.keys.isEmpty) return 0;
    final left = keys.keys.first.runes.toList();
    final right = other.keys.keys.first.runes.toList();
    final length = math.max(left.length, right.length);
    if (math.min(left.length, right.length) < 8 ||
        length > 128 ||
        (left.length - right.length).abs() > length * .12) {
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

final _editionNames = <_Version, RegExp>{
  _Version.live: RegExp(r'^(?:live\b|[0-9]{4}\s+live\b|现场|演唱会|ライブ|라이브)'),
  _Version.remix: RegExp(r'\b(?:remix|mix)\b|混音|リミックス|리믹스'),
  _Version.acoustic: RegExp(r'\bacoustic\b|不插电|アコースティック|어쿠스틱'),
  _Version.instrumental: RegExp(
    r'\b(?:instrumental|karaoke)\b|伴奏|纯音乐|钢琴版|インスト|カラオケ|반주',
  ),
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
      (_liveAlbum.hasMatch(normalized)
          ? _Version.live
          : _karaokeAlbum.hasMatch(normalized)
          ? _Version.instrumental
          : null);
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
});
typedef _Match = ({List<_Candidate> candidates, bool confident});

class _Matcher {
  _Matcher(this.query)
    : searchTitle = _searchTitle(query),
      _album = _Name(_albumText(query.album));

  final SongQuery query;
  final String searchTitle;
  late final _Title _title = _Title(searchTitle);
  final _Name _album;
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

  int _albumMatch(_Track track) {
    final direct = _album.bestMatch(track.albums.map(_albumText));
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
  late final _Version? _version = _title.version ?? _albumVersion(query.album);
  late final _Name? _locationHint =
      _title.liveLocation ?? _location(unicode.nfkc(query.album).toLowerCase());
  late final _Title _albumTitle = _Title(query.album);
  _Name get title => _title.name;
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

  _Version? _trackVersion(_Track track) =>
      track.titleInfo.first.version ??
      _albumVersion(track.albums.firstOrNull ?? '');

  double _titleScore(_Track track) {
    final primary = track.titleInfo.first;
    final album = track.albums.firstOrNull ?? '';
    final albumTitle = track.albumInfo;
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
    final locationHint = _locationHint;
    var best = 0.0;
    for (final (index, candidate) in track.titleInfo.indexed) {
      final isPrimary = index == 0;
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
      final strength = title.titleSimilarity(candidate.name);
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
    if (whole > 0) return _nameSimilarity(whole);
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
    if (missingGuests == 0) return primary;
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

  double detailPriority(_Track track) =>
      _titleScore(track) * 35 +
      _artistScore(track) * 30 +
      _nameSimilarity(_albumMatch(track)) * 10 +
      _durationScore(_durationDifference(track)) * 25;

  static double _durationScore(double? difference) {
    if (difference == null) return 0;
    if (difference <= 2) return 1;
    if (difference <= 5) return 1 - (difference - 2) * (.2 / 3);
    if (difference <= 10) return .8 - (difference - 5) * .08;
    return math.max(0, .4 - (difference - 10) * .04);
  }

  _Candidate? _score(_Track track) {
    final title = _titleScore(track);
    final artist = _artistScore(track);
    final hasArtist = _artistParts.isNotEmpty;
    if (title < (hasArtist ? .86 : .97) || (hasArtist && artist < .86)) {
      return null;
    }
    final album = _nameSimilarity(_albumMatch(track));
    final difference = _durationDifference(track);
    final input = query.duration;
    if (difference != null && difference > math.max(12, input! * .08)) {
      return null;
    }
    if (input != null &&
        difference == null &&
        (title < .96 || artist < .96 || album < .96)) {
      return null;
    }

    final weight =
        35 +
        (hasArtist ? 30 : 0) +
        (difference != null ? 25 : 0) +
        (query.album.isEmpty ? 0 : 10);
    final points =
        35 * title + 30 * artist + 25 * _durationScore(difference) + 10 * album;
    final trackTitle = track.titleInfo.first;
    final trackAlbum = track.albumInfo;
    final dedicatedRadioSingle =
        trackTitle.version == _Version.radio &&
        trackAlbum.version == _Version.radio &&
        trackAlbum.name.matches(trackTitle.name) >= 2;
    final explicitTitleVersion =
        _title.version != null && _title.version == trackTitle.version;
    final versionEvidence =
        explicitTitleVersion || (dedicatedRadioSingle && album < .96) ? 4 : 0;
    final score = points / weight * 100 + versionEvidence;
    if (score < 82) return null;
    return (track: track, score: score, title: title, artist: artist);
  }

  bool _sameCommentGroup(_Track first, _Track other) {
    final version = _trackVersion(first);
    if (version != _trackVersion(other)) return false;
    if (first.recording != null && first.recording == other.recording) {
      return true;
    }
    if (!first.artistIds.any(other.artistIds.contains) ||
        _Name(first.titles.first).matches(_Name(other.titles.first)) < 2) {
      return false;
    }
    final a = first.duration;
    final b = other.duration;
    if (a == null || b == null || (a - b).abs() > 1.5) return false;
    final sameAlbum =
        _Name(
          first.albums.firstOrNull ?? '',
        ).matches(_Name(other.albums.firstOrNull ?? '')) >=
        2;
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

    // Different catalog uploads can disagree on rights or encoding. When both
    // match the requested length and the same verified credits, allow a tie.
    return (version == null || version == _Version.radio) &&
        first.identity != null &&
        first.identity!.artistIds == other.identity?.artistIds &&
        _artistScore(first) >= .93 &&
        _artistScore(other) >= .93 &&
        (_durationDifference(first) ?? double.infinity) <= 2 &&
        (_durationDifference(other) ?? double.infinity) <= 2;
  }

  _Match? best(Iterable<_Track> tracks, {bool allowCatalogPreference = false}) {
    final ranked = tracks.map(_score).nonNulls.toList();
    if (_version == null &&
        ranked.any(
          (candidate) =>
              _trackVersion(candidate.track) == null &&
              candidate.title >= .94 &&
              candidate.artist >= .9 &&
              (_durationDifference(candidate.track) ?? double.infinity) <= 2,
        ) &&
        !radioSearchUseful(tracks)) {
      // Length agrees with an unmarked studio recording. A radio label on a
      // different entry isn't evidence that the listener asked for an edit.
      ranked.removeWhere(
        (candidate) => _trackVersion(candidate.track) == _Version.radio,
      );
    }
    ranked.sort((a, b) {
      final score = b.score.compareTo(a.score);
      if (score != 0) return score;
      final popularity = (b.track.popularity ?? 0).compareTo(
        a.track.popularity ?? 0,
      );
      if (popularity != 0) return popularity;
      final rank = (_searchRanks[a.track.id] ?? 999).compareTo(
        _searchRanks[b.track.id] ?? 999,
      );
      return rank != 0 ? rank : a.track.id.compareTo(b.track.id);
    });
    if (ranked.isEmpty) return null;
    final top = ranked.first;
    final nearby = ranked
        .skip(1)
        .takeWhile((candidate) => top.score - candidate.score <= 3);
    final alternatives = <_Candidate>[];
    final conflictingTies = <_Candidate>[];
    for (final candidate in nearby) {
      if (_sameCommentGroup(top.track, candidate.track)) {
        alternatives.add(candidate);
      } else if (top.score - candidate.score < .01) {
        conflictingTies.add(candidate);
      }
    }
    if (conflictingTies.isNotEmpty) {
      // For an unqualified studio query, a clearly dominant original release
      // can beat compilations. Specific recording hints take precedence.
      final popularity = top.track.popularity;
      final leadingAlbum = _Name(top.track.albums.firstOrNull ?? '');
      final dominantRelease =
          allowCatalogPreference &&
          _version == null &&
          query.album.isEmpty &&
          popularity != null &&
          popularity >= 70 &&
          leadingAlbum.keys.isNotEmpty &&
          conflictingTies.every((candidate) {
            final peer = candidate.track;
            final albumName = peer.albums.firstOrNull;
            return candidate.artist >= .97 &&
                candidate.title >= .97 &&
                peer.popularity != null &&
                popularity - peer.popularity! >= 35 &&
                albumName != null &&
                leadingAlbum.matches(_Name(albumName)) < 2;
          });
      if (!dominantRelease) return null;
    }

    final difference = _durationDifference(top.track);
    final album = _albumMatch(top.track);
    final confident =
        alternatives.isEmpty &&
        conflictingTies.isEmpty &&
        top.score >= 90 &&
        top.title >= .96 &&
        top.artist >= .9 &&
        (query.album.isEmpty || album >= 2) &&
        (query.duration == null || (difference != null && difference <= 5));
    return (candidates: [top, ...alternatives.take(2)], confident: confident);
  }

  bool hasPlausibleIdentity(Iterable<_Track> tracks) => tracks.any(
    (track) =>
        _titleScore(track) >= .86 &&
        (query.artist.isEmpty || _artistScore(track) >= .86),
  );

  String rejectionReason(Iterable<_Track> tracks) {
    if (!hasPlausibleIdentity(tracks)) return 'no_candidate';
    return tracks.any((track) => _score(track) != null)
        ? 'ambiguous_recording'
        : 'below_threshold';
  }
}
