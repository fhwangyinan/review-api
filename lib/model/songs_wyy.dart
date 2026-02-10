class SongsWYY {
  int songId = 0;
  String name = '';
  String artist = '';
  String album = '';
  Map<String, Object> toJson() {
    return {"songId": songId, "name": name, "artist": artist, "album": album};
  }
}
