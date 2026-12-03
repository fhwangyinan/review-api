import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;

class HttpsUtils {
  HttpsUtils({http.Client? client}) : _client = client;

  final http.Client? _client;
  final Map<String, String> _headers = {
    'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };

  /// GET
  Future<XResponse> get({
    required String host,
    Map<String, dynamic> params = const {},
    Map<String, String>? header,
    Duration timeout = const Duration(seconds: 30),
    bool isBinary = false,
  }) async {
    if (host.isEmpty) {
      return XResponse(code: 400);
    }

    final headers = {..._headers, ...?header};

    if (params.isNotEmpty) {
      final query = params.entries.map((e) => '${e.key}=${e.value}').join('&');
      host += host.contains('?') ? '&$query' : '?$query';
    }

    final client = _client ?? http.Client();
    final abort = Completer<void>();
    final request = http.AbortableRequest(
      'GET',
      Uri.parse(host),
      abortTrigger: abort.future,
    );
    request.headers.addAll(headers);

    try {
      final response = await client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(
            timeout,
            onTimeout: () {
              abort.complete();
              throw TimeoutException('Upstream request timed out', timeout);
            },
          );

      final statusCode = response.statusCode;

      if (isBinary) {
        return XResponse(body: response.bodyBytes, code: statusCode);
      }

      final bodyRaw = const Utf8Decoder()
          .convert(response.bodyBytes)
          .trimLeft();

      if (statusCode >= 200 && statusCode < 300) {
        dynamic body;

        if (bodyRaw.startsWith('{') || bodyRaw.startsWith('[')) {
          try {
            body = jsonDecode(bodyRaw);
          } catch (_) {
            body = bodyRaw;
          }
        } else {
          body = bodyRaw;
        }

        return XResponse(body: body, code: statusCode);
      }

      return XResponse(code: statusCode);
    } on http.ClientException {
      return XResponse(code: 502);
    } on SocketException {
      return XResponse(code: 502);
    } on TimeoutException {
      return XResponse(code: 504);
    } finally {
      if (_client == null) client.close();
    }
  }
}

class XResponse {
  dynamic body;
  int code;
  String msg;

  static const Map<int, String> _httpStatusCode = {
    200: 'OK',
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
    504: 'Gateway Timeout',
  };

  XResponse({this.body = const {}, this.code = 501, String? msg})
    : msg = msg ?? (_httpStatusCode[code] ?? 'HTTP $code');

  factory XResponse.fromJson(Map<String, dynamic> json) {
    return XResponse(
      body: json['body'],
      code: json['code'] ?? 501,
      msg: json['msg'],
    );
  }

  Map<String, dynamic> toJson() => {'body': body, 'code': code, 'msg': msg};
}
