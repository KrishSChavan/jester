// What Swift sees of the C libraries his voice is made with (Phone/VoiceMaker.swift): sherpa-onnx's C interface,
// from Frameworks/ (scripts/phone.mjs fetches it), and iOS's own bzip2, which unpacks the voice as it's fetched.
#include "sherpa-onnx/c-api/c-api.h"
#include <bzlib.h>
