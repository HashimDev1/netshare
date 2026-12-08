import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/theme/theme_controller.dart';

/// Shared 6-digit OTP verification input built on NetSharePalette.
/// Supports digit auto-advance, backspace reverse navigation, 6-digit paste,
/// numeric keyboard, and platform one-time-code autofill.
class OtpCodeInput extends StatefulWidget {
  final ValueChanged<String> onChanged;
  final ValueChanged<String>? onCompleted;
  final bool enabled;

  const OtpCodeInput({
    super.key,
    required this.onChanged,
    this.onCompleted,
    this.enabled = true,
  });

  @override
  State<OtpCodeInput> createState() => OtpCodeInputState();
}

class OtpCodeInputState extends State<OtpCodeInput> {
  static const int _length = 6;
  late final List<TextEditingController> _controllers;
  late final List<FocusNode> _focusNodes;
  late final List<FocusNode> _listenerFocusNodes;
  bool _updating = false;

  @override
  void initState() {
    super.initState();
    _controllers = List.generate(_length, (_) => TextEditingController());
    _focusNodes = List.generate(_length, (_) => FocusNode());
    _listenerFocusNodes = List.generate(_length, (_) => FocusNode(skipTraversal: true));
  }

  @override
  void dispose() {
    for (final c in _controllers) {
      c.dispose();
    }
    for (final f in _focusNodes) {
      f.dispose();
    }
    for (final f in _listenerFocusNodes) {
      f.dispose();
    }
    super.dispose();
  }

  String get currentCode => _controllers.map((c) => c.text).join();

  void clear() {
    _updating = true;
    for (final c in _controllers) {
      c.clear();
    }
    _updating = false;
    widget.onChanged('');
    if (_focusNodes.isNotEmpty) {
      _focusNodes.first.requestFocus();
    }
  }

  void _applyPasted(String digits, {int startIndex = 0}) {
    _updating = true;
    final clean = digits.replaceAll(RegExp(r'\D'), '');
    if (startIndex == 0 || clean.length >= _length) {
      for (var i = 0; i < _length; i++) {
        _controllers[i].text = i < clean.length ? clean[i] : '';
      }
      final nextFocus = clean.length >= _length ? _length - 1 : clean.length;
      _focusNodes[nextFocus].requestFocus();
    } else {
      for (var i = 0; i < clean.length && startIndex + i < _length; i++) {
        _controllers[startIndex + i].text = clean[i];
      }
      final nextFocus = (startIndex + clean.length).clamp(0, _length - 1);
      _focusNodes[nextFocus].requestFocus();
    }
    _updating = false;
    final code = currentCode;
    widget.onChanged(code);
    if (code.length == _length) {
      widget.onCompleted?.call(code);
    }
  }

  void _onFieldChanged(int index, String value) {
    if (_updating) return;
    final digits = value.replaceAll(RegExp(r'\D'), '');

    if (digits.length > 1) {
      _applyPasted(digits, startIndex: digits.length >= _length ? 0 : index);
      return;
    }

    if (digits.isNotEmpty) {
      _updating = true;
      _controllers[index].text = digits;
      _controllers[index].selection = const TextSelection.collapsed(offset: 1);
      _updating = false;
      if (index < _length - 1) {
        _focusNodes[index + 1].requestFocus();
      } else {
        _focusNodes[index].unfocus();
      }
    } else {
      if (index > 0) {
        _focusNodes[index - 1].requestFocus();
      }
    }

    final code = currentCode;
    widget.onChanged(code);
    if (code.length == _length) {
      widget.onCompleted?.call(code);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = NetSharePalette.of(context);
    return AutofillGroup(
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: List.generate(_length, (index) {
          final hasValue = _controllers[index].text.isNotEmpty;
          return SizedBox(
            width: 44,
            height: 54,
            child: Semantics(
              label: 'Verification digit ${index + 1}',
              child: KeyboardListener(
                focusNode: _listenerFocusNodes[index],
                onKeyEvent: (event) {
                  if (event is KeyDownEvent &&
                      event.logicalKey == LogicalKeyboardKey.backspace &&
                      _controllers[index].text.isEmpty &&
                      index > 0) {
                    _controllers[index - 1].clear();
                    _focusNodes[index - 1].requestFocus();
                    widget.onChanged(currentCode);
                  }
                },
                child: TextField(
                  controller: _controllers[index],
                  focusNode: _focusNodes[index],
                  enabled: widget.enabled,
                  textAlign: TextAlign.center,
                  keyboardType: TextInputType.number,
                  textInputAction: index == _length - 1
                      ? TextInputAction.done
                      : TextInputAction.next,
                  autofillHints: index == 0 ? const [AutofillHints.oneTimeCode] : null,
                  style: TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    color: p.textPrimary,
                  ),
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                  ],
                  decoration: InputDecoration(
                    counterText: '',
                    contentPadding: EdgeInsets.zero,
                    filled: true,
                    fillColor: p.canvas,
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(
                        color: hasValue ? p.cyan : p.border,
                        width: hasValue ? 1.5 : 1,
                      ),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(color: p.cyan, width: 1.8),
                    ),
                    disabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(color: p.border.withValues(alpha: 0.5)),
                    ),
                  ),
                  onChanged: (v) => _onFieldChanged(index, v),
                ),
              ),
            ),
          );
        }),
      ),
    );
  }
}
