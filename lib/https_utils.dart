import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;

class HttpsUtils {
  final Map<String, String> _headers = {'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'};

  /// GET
  Future<XResponse> get({required String host, Map<String, dynamic> params = const {}, Map<String, String>? header, int timeout = 30, bool isBinary = false}) async {
    if (host.isEmpty) {
      return XResponse(code: 400);
    }

    final headers = {..._headers, ...?header};

    if (params.isNotEmpty) {
      final query = params.entries.map((e) => '${e.key}=${e.value}').join('&');
      host += host.contains('?') ? '&$query' : '?$query';
    }

    final client = http.Client();

    try {
      final response = await client.get(Uri.parse(host), headers: headers).timeout(Duration(seconds: timeout));

      final statusCode = response.statusCode;

      if (isBinary) {
        return XResponse(body: response.bodyBytes, code: statusCode);
      }

      final bodyRaw = const Utf8Decoder().convert(response.bodyBytes);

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
    } on SocketException {
      return XResponse(code: 502);
    } on TimeoutException {
      return XResponse(code: 504);
    } finally {
      client.close();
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

  XResponse({this.body = const {}, this.code = 501, String? msg}) : msg = msg ?? (_httpStatusCode[code] ?? 'HTTP $code');

  factory XResponse.fromJson(Map<String, dynamic> json) {
    return XResponse(body: json['body'], code: json['code'] ?? 501, msg: json['msg']);
  }

  Map<String, dynamic> toJson() => {'body': body, 'code': code, 'msg': msg};
}
