class SongsComment {
  String id;
  String nick;
  String avatarurl;
  String content;
  int praiseNum;
  int createTime;
  String commentId;
  int type;

  SongsComment({required this.id, required this.nick, required this.avatarurl, required this.content, this.praiseNum = 0, this.createTime = 0, required this.commentId, this.type = 0});

  Map<String, dynamic> toJson() => {'nick': nick, 'avatarurl': avatarurl, 'content': content, 'praiseNum': praiseNum, 'createTime': createTime, 'commentId': commentId, 'type': type};
}
