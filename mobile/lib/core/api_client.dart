import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;

class ApiException implements Exception {
  final int statusCode;
  final String message;
  final String? code;

  ApiException(this.statusCode, this.message, {this.code});

  @override
  String toString() => message;
}

class ApiClient {
  String baseUrl;
  String? token;

  ApiClient({required this.baseUrl, this.token});

  Uri _uri(String path) {
    final cleanBase = baseUrl.endsWith('/') ? baseUrl.substring(0, baseUrl.length - 1) : baseUrl;
    return Uri.parse('$cleanBase$path');
  }

  Map<String, String> _headers() => {
        'Content-Type': 'application/json',
        if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
      };

  Future<Map<String, dynamic>> get(String path) async {
    final res = await http.get(_uri(path), headers: _headers()).timeout(const Duration(seconds: 12));
    return _handleResponse(res);
  }

  Future<String> getText(String path) async {
    final res = await http.get(_uri(path), headers: _headers()).timeout(const Duration(seconds: 12));
    if (res.statusCode >= 400) {
      throw ApiException(res.statusCode, 'Request failed (${res.statusCode})');
    }
    return res.body;
  }

  Future<Map<String, dynamic>> post(String path, [Map<String, dynamic>? body]) async {
    final res = await http
        .post(_uri(path), headers: _headers(), body: jsonEncode(body ?? {}))
        .timeout(const Duration(seconds: 12));
    return _handleResponse(res);
  }

  Future<Map<String, dynamic>> patch(String path, [Map<String, dynamic>? body]) async {
    final res = await http
        .patch(_uri(path), headers: _headers(), body: jsonEncode(body ?? {}))
        .timeout(const Duration(seconds: 12));
    return _handleResponse(res);
  }

  Future<Map<String, dynamic>> delete(String path) async {
    final res = await http.delete(_uri(path), headers: _headers()).timeout(const Duration(seconds: 12));
    return _handleResponse(res);
  }

  Future<String> uploadFile(File file) async {
    final req = http.MultipartRequest('POST', _uri('/api/upload'));
    if (token != null && token!.isNotEmpty) {
      req.headers['Authorization'] = 'Bearer $token';
    }
    req.files.add(await http.MultipartFile.fromPath('file', file.path));
    final streamed = await req.send().timeout(const Duration(seconds: 20));
    final res = await http.Response.fromStream(streamed);
    final data = _handleResponse(res);
    return data['url'] as String;
  }

  Map<String, dynamic> _handleResponse(http.Response res) {
    final dynamic decoded = res.body.isNotEmpty ? jsonDecode(res.body) : {};
    if (res.statusCode >= 400) {
      final msg = decoded is Map && decoded['error'] != null
          ? decoded['error'].toString()
          : 'Request failed (${res.statusCode})';
      final code = decoded is Map && decoded['code'] != null ? decoded['code'].toString() : null;
      throw ApiException(res.statusCode, msg, code: code);
    }
    return decoded is Map<String, dynamic> ? decoded : {'data': decoded};
  }
}
