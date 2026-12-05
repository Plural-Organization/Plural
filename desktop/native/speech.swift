// plural-speech <file.wav> <locale>: macOS on-device speech to text for the desktop app's mic.
// Prints one JSON line: {"text": "..."} or {"error": "permission" | "language" | "failed", "message": "..."}.
// Built by scripts/build-electron.mjs with an embedded Info.plist that carries the usage text.
import Foundation
import Speech

func emit(_ object: [String: String]) {
    if let data = try? JSONSerialization.data(withJSONObject: object) {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
}

// macOS asks for speech permission on behalf of the "responsible" process. Started by the app,
// that would be Plural (or, while developing, Electron, whose bundle has no speech usage text, so
// macOS would stop us). Run once more as our own responsible process, so the prompt names this
// helper and reads its embedded Info.plist.
if ProcessInfo.processInfo.environment["PLURAL_SPEECH_CHILD"] == nil {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    if let handle = dlopen(nil, RTLD_NOW), let symbol = dlsym(handle, "responsibility_spawnattrs_setdisclaim") {
        let disclaim = unsafeBitCast(symbol, to: Disclaim.self)
        var attrs: posix_spawnattr_t?
        posix_spawnattr_init(&attrs)
        _ = disclaim(&attrs, 1)
        var environment = ProcessInfo.processInfo.environment
        environment["PLURAL_SPEECH_CHILD"] = "1"
        let envp = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        let argv = CommandLine.arguments.map { strdup($0) } + [nil]
        var pid: pid_t = 0
        let spawned = posix_spawn(&pid, CommandLine.arguments[0], nil, &attrs, argv, envp)
        posix_spawnattr_destroy(&attrs)
        if spawned == 0 {
            var status: Int32 = 0
            waitpid(pid, &status, 0)
            exit((status >> 8) & 0xff)
        }
    }
    // Without the disclaim call, carry on in this process; packaged builds have the usage text.
}

let args = CommandLine.arguments
guard args.count >= 3 else {
    emit(["error": "failed", "message": "usage: plural-speech <file.wav> <locale>"])
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
let locale = Locale(identifier: args[2])

SFSpeechRecognizer.requestAuthorization { status in
    guard status == .authorized else {
        emit(["error": "permission"])
        exit(3)
    }
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
        emit(["error": "language"])
        exit(4)
    }
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.shouldReportPartialResults = false
    if recognizer.supportsOnDeviceRecognition {
        request.requiresOnDeviceRecognition = true
    }
    recognizer.recognitionTask(with: request) { result, error in
        if let error = error {
            emit(["error": "failed", "message": error.localizedDescription])
            exit(5)
        }
        if let result = result, result.isFinal {
            emit(["text": result.bestTranscription.formattedString])
            exit(0)
        }
    }
}

RunLoop.main.run(until: Date().addingTimeInterval(80))
emit(["error": "failed", "message": "timed out"])
exit(6)
