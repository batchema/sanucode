internal import UIKit

/// While `isActive`, a drag that starts in the recognizer's view belongs to its content, so the
/// stack's back gestures (iOS 26's full-screen one included) wait for this recognizer to fail
/// instead of moving the page.
final class BackGestureBlocker: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
  private let isActive: () -> Bool

  init(isActive: @escaping () -> Bool) {
    self.isActive = isActive
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func shouldBeRequiredToFail(by otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    var responder = view?.next
    while let current = responder {
      if let navigation = current as? UINavigationController {
        if otherGestureRecognizer === navigation.interactivePopGestureRecognizer { return true }
        if #available(iOS 26.0, *),
          otherGestureRecognizer === navigation.interactiveContentPopGestureRecognizer
        {
          return true
        }
      }
      responder = current.next
    }
    return false
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    isActive()
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}
