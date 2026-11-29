import CryptoKit
import Foundation
import LocalAuthentication
import Security

let anchorDirectory = "/Library/Application Support/keel"
let keyBlobPath = anchorDirectory + "/approver-key.blob"

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data(("keel-approve-signer: " + message + "\n").utf8))
  exit(1)
}

func presenceGatedAccess() -> SecAccessControl {
  var error: Unmanaged<CFError>?
  guard let access = SecAccessControlCreateWithFlags(
    nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error)
  else { fail("cannot build the access control: \(String(describing: error?.takeRetainedValue()))") }
  return access
}

func createKey(writingTo prefix: String) {
  guard SecureEnclave.isAvailable else { fail("this Mac has no Secure Enclave") }
  do {
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: presenceGatedAccess())
    try key.dataRepresentation.write(to: URL(fileURLWithPath: prefix + ".blob"))
    try Data(key.publicKey.pemRepresentation.utf8).write(to: URL(fileURLWithPath: prefix + ".pub"))
  } catch {
    fail("cannot create the key: \(error)")
  }
}

func reason(for payload: Data) -> String {
  guard let evidence = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else {
    fail("the payload is not a JSON object")
  }
  switch evidence["kind"] as? String {
  case "approval":
    guard let root = evidence["root_run_id"] as? String, let heads = evidence["heads"] as? [String: Any] else {
      fail("an approval payload needs root_run_id and heads")
    }
    return "approve merging review chain \(root) in \(heads.keys.sorted().joined(separator: ", "))"
  case "promote":
    guard let repo = evidence["repo"] as? String, let head = evidence["head"] as? String else {
      fail("a promote payload needs repo and head")
    }
    return "approve promoting \(head.prefix(12)) to production in \(repo)"
  default:
    fail("unknown payload kind")
  }
}

func confirmedContext(reason: String) -> LAContext {
  let context = LAContext()
  let finished = DispatchSemaphore(value: 0)
  var confirmed = false
  var failure: Error?
  context.evaluateAccessControl(presenceGatedAccess(), operation: .useKeySign, localizedReason: reason) { success, error in
    confirmed = success
    failure = error
    finished.signal()
  }
  finished.wait()
  guard confirmed else { fail("the owner did not confirm: \(failure.map { "\($0)" } ?? "declined")") }
  return context
}

func sign() {
  let payload = FileHandle.standardInput.readDataToEndOfFile()
  let context = confirmedContext(reason: reason(for: payload))
  do {
    let blob = try Data(contentsOf: URL(fileURLWithPath: keyBlobPath))
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
    let signature = try key.signature(for: payload)
    print(signature.derRepresentation.base64EncodedString())
  } catch {
    fail("cannot sign: \(error)")
  }
}

let arguments = CommandLine.arguments
switch (arguments.count, arguments.count > 1 ? arguments[1] : "") {
case (3, "init"): createKey(writingTo: arguments[2])
case (2, "sign"): sign()
default: fail("usage: keel-approve-signer init <output-prefix> | sign < payload")
}
