const _netEaseEmoji = {
  '装可爱': '🥺',
  '欣赏音乐': '🎶',
  '认可': '👍',
  '乞求': '🙏',
  'EMO听歌': '😔🎧',
  '偷笑': '🤭',
  '吃瓜': '🍉',
  '偷窥': '👀',
  '感动': '🥹',
  '期待': '🤩',
  '难顶': '😩',
  '庆祝': '🎉',
  '笑了': '😄',
  '爆笑': '🤣',
  '心动': '💓',
  '难过': '😞',
  '亲吻': '😘',
  '笑哭了': '😂',
  '哭哭': '😭',
  '脸红': '😳',
  '搞怪': '🤪',
  '耍酷': '😎',
  '害怕': '😨',
  '唉': '😮‍💨',
  '愤怒': '😡',
  '邪魅一笑': '😏',
  '举手': '🙋',
  '问号': '❓',
  '超好听': '🎵',
  '抱抱你': '🫂',
  '生日': '🎂',
  '伤心': '💔',
  '很棒': '👏',
  '许愿': '🌠',
  '加油呀': '💪',
  '蹲蹲': '🧎',
  '超绝': '🔥',
  '加一': '➕1️⃣',
  '单曲循环': '🔂',
  '红心': '❤️',
  '橙心': '🧡',
  '黄心': '💛',
  '绿心': '💚',
  '蓝心': '💙',
  '紫心': '💜',
  '闪烁': '✨',
};

final _emojiLabel = RegExp(r'\[([^\[\]\r\n]+)\]');

String mapCommentEmoji(String text) => text.replaceAllMapped(
  _emojiLabel,
  (match) => _netEaseEmoji[match[1]] ?? match[0]!,
);

List<Object?> mapCommentListEmoji(List<Object?> comments) => [
  for (final comment in comments)
    if (comment is Map<String, dynamic>)
      {
        ...comment,
        if (comment['content'] case final String content)
          'content': mapCommentEmoji(content),
        if (comment['beReplied'] case final List<Object?> replies)
          'beReplied': mapCommentListEmoji(replies),
      }
    else
      comment,
];
