import Compression
import Foundation
import JavaScriptCore

let resultPrefix = "__REX_JSC_RESULT__"

func emit(_ payload: [String: Any], exitCode: Int32) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: payload, options: [])
    let text = String(data: data, encoding: .utf8)!
    print(resultPrefix + text)
    exit(exitCode)
}

func fail(_ message: String) -> Never {
    emit(["ok": false, "error": message], exitCode: 1)
}

func jsJSONLiteral(_ value: Any) -> String {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [])
    return String(data: data, encoding: .utf8)!
}

final class HTTPResultBox: @unchecked Sendable {
    private let lock = NSLock()
    private var storedData: Data?
    private var storedResponse: URLResponse?
    private var storedError: Error?

    func store(data: Data?, response: URLResponse?, error: Error?) {
        lock.lock()
        storedData = data
        storedResponse = response
        storedError = error
        lock.unlock()
    }

    func snapshot() -> (Data?, URLResponse?, Error?) {
        lock.lock()
        defer { lock.unlock() }
        return (storedData, storedResponse, storedError)
    }
}

let nativeSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForRequest = 60
    configuration.timeoutIntervalForResource = 90
    return URLSession(configuration: configuration)
}()

func inflateZlib(_ data: Data) -> Data? {
    guard !data.isEmpty else { return Data() }
    var capacity = max(64 * 1024, data.count * 4)
    while capacity <= 64 * 1024 * 1024 {
        var output = Data(count: capacity)
        let decodedSize = output.withUnsafeMutableBytes { destination in
            data.withUnsafeBytes { source in
                compression_decode_buffer(
                    destination.bindMemory(to: UInt8.self).baseAddress!,
                    capacity,
                    source.bindMemory(to: UInt8.self).baseAddress!,
                    data.count,
                    nil,
                    COMPRESSION_ZLIB
                )
            }
        }
        if decodedSize > 0 {
            output.removeSubrange(decodedSize..<output.count)
            return output
        }
        capacity *= 2
    }
    return nil
}

func parseHTTPData(_ data: Data, options: [String: Any]) -> Any {
    if options["base64Data"] as? Bool == true {
        return data.base64EncodedString()
    }
    if options["zlibMode"] as? Bool == true {
        guard let inflated = inflateZlib(data),
              let text = String(data: inflated, encoding: .utf8) else {
            return NSNull()
        }
        return text
    }
    if let decoded = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) {
        return decoded
    }
    if let text = String(data: data, encoding: .utf8) {
        return text
    }
    return data.base64EncodedString()
}

func performNativeHTTP(payloadJSON: String) -> String {
    let errorPayload: (String) -> String = { message in
        let data = try! JSONSerialization.data(withJSONObject: ["error": message], options: [])
        return String(data: data, encoding: .utf8)!
    }

    guard let payloadData = payloadJSON.data(using: .utf8),
          let payload = try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any],
          let method = payload["method"] as? String,
          let urlString = payload["url"] as? String,
          let url = URL(string: urlString) else {
        return errorPayload("invalid native HTTP request")
    }

    var request = URLRequest(url: url)
    request.httpMethod = method
    request.httpShouldHandleCookies = true
    let timeout = min(30, max(0.1, ((payload["timeout"] as? NSNumber)?.doubleValue ?? 30000) / 1000))
    request.timeoutInterval = timeout

    if let headers = payload["headers"] as? [String: Any] {
        for (name, value) in headers {
            guard let text = value as? String else { continue }
            request.setValue(text, forHTTPHeaderField: name)
        }
    }
    if method != "GET", let body = payload["body"] as? String {
        request.httpBody = body.data(using: .utf8)
    }

    let box = HTTPResultBox()
    let semaphore = DispatchSemaphore(value: 0)
    let task = nativeSession.dataTask(with: request) { data, response, error in
        box.store(data: data, response: response, error: error)
        semaphore.signal()
    }
    task.resume()

    if semaphore.wait(timeout: .now() + timeout + 5) == .timedOut {
        task.cancel()
        return errorPayload("HTTP request timed out after \(Int(timeout))s: \(url.host ?? "unknown host")\(url.path)")
    }

    let (data, response, error) = box.snapshot()
    if let error {
        return errorPayload("HTTP request failed: \(error.localizedDescription)")
    }
    guard let httpResponse = response as? HTTPURLResponse else {
        return errorPayload("HTTP request returned an invalid response")
    }

    var headers: [String: String] = [:]
    for (name, value) in httpResponse.allHeaderFields {
        headers[String(describing: name).lowercased()] = String(describing: value)
    }

    let jsonBody = (data?.count ?? 0) < 4096
        ? (try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any] : nil
    let responsePayload: [String: Any] = [
        "data": parseHTTPData(data ?? Data(), options: payload),
        "upstreamCode": jsonBody?["code"] ?? NSNull(),
        "bytes": data?.count ?? 0,
        "status": httpResponse.statusCode,
        "statusCode": httpResponse.statusCode,
        "headers": headers,
        "finalUrl": httpResponse.url?.absoluteString ?? urlString
    ]
    do {
        let responseData = try JSONSerialization.data(withJSONObject: responsePayload, options: [])
        return String(data: responseData, encoding: .utf8)!
    } catch {
        return errorPayload("unable to serialize HTTP response: \(error.localizedDescription)")
    }
}

guard CommandLine.arguments.count >= 2 else {
    fail("usage: rex-jsc-harness <bundle.js> [--live <case.json>]")
}

let bundlePath = CommandLine.arguments[1]
let bundle: String
do {
    bundle = try String(contentsOfFile: bundlePath, encoding: .utf8)
} catch {
    fail("unable to read bundle: \(error)")
}

var liveCase: [String: Any]? = nil
if let liveFlag = CommandLine.arguments.firstIndex(of: "--live") {
    guard CommandLine.arguments.count > liveFlag + 1 else {
        fail("--live requires a case JSON file")
    }
    do {
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[liveFlag + 1]))
        liveCase = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard liveCase != nil else { fail("invalid live case JSON") }
    } catch {
        fail("unable to load live case JSON")
    }
}

let offlineHTTPBridge = """
Widget.http = {
    get: async url => {
        const path = __rexPathOf(url);
        globalThis.__rexRequests.push(path);
        if (path === "/api/v2/search/anime") {
            return {
                statusCode: 200,
                headers: {},
                data: {
                    animes: [{
                        animeId: 9001,
                        bangumiId: "9001",
                        animeTitle: "JSC probe",
                        startDate: "2026-01-01",
                        type: "tvseries",
                        typeDescription: "TV"
                    }]
                }
            };
        }
        if (path === "/api/v2/bangumi/9001") {
            return {
                statusCode: 200,
                headers: {},
                data: {
                    bangumi: {
                        episodes: [{
                            episodeId: 900101,
                            episodeTitle: "E1",
                            episodeNumber: "1"
                        }]
                    }
                }
            };
        }
        if (path === "/api/v2/comment/900101") {
            return {
                statusCode: 200,
                headers: {},
                data: {
                    comments: [{ p: "1,1,16777215", m: "JSC Rex probe" }]
                }
            };
        }
        throw new Error("unexpected GET " + url);
    },
    post: async url => {
        throw new Error("unexpected POST " + url);
    }
};
"""

let liveHTTPBridge = """
const __rexNativeHttp = payload => {
    const response = JSON.parse(__rexNativeHttpJSON(JSON.stringify(payload)));
    if (response.error) throw new Error(response.error);
    return response;
};

const __rexAppendParams = (url, params) => {
    if (!params || typeof params !== "object") return url;
    const hashIndex = url.indexOf("#");
    const hash = hashIndex < 0 ? "" : url.slice(hashIndex);
    const base = hashIndex < 0 ? url : url.slice(0, hashIndex);
    const separator = base.includes("?") ? "&" : "?";
    const query = Object.keys(params).map(key => {
        const value = params[key];
        if (Array.isArray(value)) {
            return value.map(item => encodeURIComponent(key) + "=" + encodeURIComponent(item)).join("&");
        }
        return encodeURIComponent(key) + "=" + encodeURIComponent(value == null ? "" : value);
    }).filter(Boolean).join("&");
    return query ? base + separator + query + hash : url;
};

const __rexRequestMeta = url => {
    const parsed = new URL(url);
    return { host: parsed.host, path: parsed.pathname };
};

const __rexRecordLiveRequest = (method, url, startedAt, response, error) => {
    const meta = __rexRequestMeta(url);
    if (__rexLiveConfig.params.proxyUrl || ["custom", "vod", "other"].includes(__rexLiveConfig.source)) meta.path = "/[configured-endpoint]";
    globalThis.__rexRequests.push(meta.path);
    globalThis.__rexRequestDetails.push({
        method,
        host: meta.host,
        path: meta.path,
        status: response && (response.statusCode || response.status) || null,
        bytes: response && Number.isFinite(Number(response.bytes)) ? Number(response.bytes) : null,
        upstreamCode: response && response.upstreamCode,
        durationMs: Date.now() - startedAt,
        error: error ? String(error.message || error) : null
    });
};

Widget.http = {
    get: async (url, options = {}) => {
        const startedAt = Date.now();
        const finalUrl = __rexAppendParams(url, options.params);
        try {
            const response = __rexNativeHttp({
                method: "GET",
                url: finalUrl,
                headers: options.headers || {},
                timeout: Number(options.timeout) || 30000,
                base64Data: options.base64Data === true,
                zlibMode: options.zlibMode === true
            });
            __rexRecordLiveRequest("GET", finalUrl, startedAt, response, null);
            return response;
        } catch (error) {
            __rexRecordLiveRequest("GET", finalUrl, startedAt, null, error);
            throw error;
        }
    },
    post: async (url, body, options = {}) => {
        const startedAt = Date.now();
        const finalUrl = __rexAppendParams(url, options.params);
        const payload = typeof body === "string" ? body : JSON.stringify(body);
        try {
            const response = __rexNativeHttp({
                method: "POST",
                url: finalUrl,
                headers: options.headers || {},
                body: payload,
                timeout: Number(options.timeout) || 30000,
                base64Data: options.base64Data === true,
                zlibMode: options.zlibMode === true
            });
            __rexRecordLiveRequest("POST", finalUrl, startedAt, response, null);
            return response;
        } catch (error) {
            __rexRecordLiveRequest("POST", finalUrl, startedAt, null, error);
            throw error;
        }
    }
};
"""

let bootstrap = """
globalThis.__rexJsc = { done: false, error: null, output: null };
globalThis.__rexRequests = [];
globalThis.__rexRequestDetails = [];
const __rexStore = Object.create(null);

const __rexPathOf = url => {
    const withoutHash = String(url).split("#")[0];
    const withoutQuery = withoutHash.split("?")[0];
    const scheme = withoutQuery.indexOf("://");
    if (scheme < 0) return withoutQuery;
    const pathStart = withoutQuery.indexOf("/", scheme + 3);
    return pathStart < 0 ? "/" : withoutQuery.slice(pathStart);
};

const __rexGlobals = () => ({
    url: typeof globalThis.URL,
    urlSearchParams: typeof globalThis.URLSearchParams,
    process: typeof globalThis.process,
    buffer: typeof globalThis.Buffer,
    require: typeof globalThis.require,
    fetch: typeof globalThis.fetch,
    textEncoder: typeof globalThis.TextEncoder,
    textDecoder: typeof globalThis.TextDecoder,
    module: typeof globalThis.module,
    exports: typeof globalThis.exports,
    queueMicrotask: typeof globalThis.queueMicrotask,
    structuredClone: typeof globalThis.structuredClone
});

globalThis.__rexPreGlobals = __rexGlobals();
globalThis.Widget = {
    storage: {
        get: key => Object.prototype.hasOwnProperty.call(__rexStore, key) ? __rexStore[key] : null,
        set: (key, value) => { __rexStore[key] = value; },
        remove: key => { delete __rexStore[key]; },
        clear: () => { Object.keys(__rexStore).forEach(key => delete __rexStore[key]); }
    }
};
\(liveCase == nil ? offlineHTTPBridge : liveHTTPBridge)
"""

let offlineScenario = """
globalThis.__rexPostGlobals = __rexGlobals();

const __rexParams = {
    title: "JSC probe",
    type: "tv",
    tmdbId: "9001",
    season: 1,
    episode: 1,
    sourceOrder: "local,custom",
    customSourceApiUrl: "https://forward.test",
    tmdbApiKey: ""
};

(async () => {
    try {
        const search = await searchDanmu(__rexParams);
        const episodes = await getDetailById({ ...__rexParams, animeId: 9001 });
        const segments = await getCommentsById({ ...__rexParams, commentId: episodes[0].episodeId });
        const result = await getDanmuWithSegmentTime({ ...__rexParams, segmentTime: 0 });

        const params = new URLSearchParams("combine_start=0&combine_end=10&name=%E7%8E%8B%E5%9B%BD+%E6%8E%92%E5%90%8D");
        params.append("extra", "1");
        params.set("combine_end", "20");
        params.delete("extra");

        globalThis.__rexJsc.output = JSON.stringify({
            ok: true,
            mode: "offline",
            preGlobals: globalThis.__rexPreGlobals,
            postGlobals: globalThis.__rexPostGlobals,
            polyfill: {
                start: params.get("combine_start"),
                end: params.get("combine_end"),
                name: params.get("name"),
                missing: params.get("missing"),
                keys: Array.from(params.keys()),
                text: params.toString(),
                size: params.size
            },
            masked: maskCredentialParams("https://example.test/x?sign=secret&from=rex"),
            requests: globalThis.__rexRequests,
            searchCount: search.animes.length,
            searchIds: search.animes.map(anime => anime.animeId),
            episodeCount: episodes.length,
            episodeIds: episodes.map(episode => episode.episodeId),
            segmentCount: segments.length,
            finalCount: result.count,
            finalComment: result.comments && result.comments[0] ? result.comments[0].m : null
        });
    } catch (error) {
        globalThis.__rexJsc.error = String(error && error.stack || error);
    } finally {
        globalThis.__rexJsc.done = true;
    }
})();
"""

var liveScenario = ""
if let liveCase {
    do {
        let scenarioPath = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("rex-jsc-live-scenario.js")
        liveScenario = "const __rexLiveConfig = \(jsJSONLiteral(liveCase));\n"
            + (try String(contentsOf: scenarioPath, encoding: .utf8))
    } catch {
        fail("unable to load live scenario")
    }
}

var exceptionMessage: String?
let context = JSContext()!
context.exceptionHandler = { _, error in
    exceptionMessage = error?.toString() ?? "unknown JavaScriptCore error"
}

if liveCase != nil {
    let nativeHTTPBlock: @convention(block) (String) -> String = { payload in
        performNativeHTTP(payloadJSON: payload)
    }
    context.setObject(nativeHTTPBlock, forKeyedSubscript: "__rexNativeHttpJSON" as NSString)
}

context.evaluateScript(bootstrap + "\n" + bundle + "\n" + (liveCase == nil ? offlineScenario : liveScenario))

if let exceptionMessage {
    fail(exceptionMessage)
}

let state = context.objectForKeyedSubscript("__rexJsc")

if let outputValue = state?.objectForKeyedSubscript("output"),
   !outputValue.isUndefined,
   !outputValue.isNull,
   let output = outputValue.toString() {
    print(resultPrefix + output)
    exit(0)
}

if let errorValue = state?.objectForKeyedSubscript("error"),
   !errorValue.isUndefined,
   !errorValue.isNull,
   let asyncError = errorValue.toString() {
    fail(asyncError)
}

fail("JavaScriptCore scenario did not produce output")
