# Real-Time Pose-to-Reference Alignment Plan for LLM Coaching

## Goal
Build a system that:
1. Processes a reference video into a sequence of pose feature vectors
2. Aligns incoming live pose frames to the correct part of that reference sequence in real time
3. Computes structured pose differences from the aligned reference
4. Sends those differences to an LLM for instruction generation

---

## Core Idea
The LLM should NOT receive raw pose sequences or run alignment itself.

Pipeline:
Reference video → Reference feature sequence → Live feature buffer → DTW alignment → Aligned reference → Differences → LLM → Instruction

---

## System Architecture

### Reference Processing
- Run pose estimation on each frame
- Normalize pose
- Extract features (keypoints, angles, relative positions)
- Store sequence

### Live Processing
- Extract pose per frame
- Normalize
- Maintain rolling buffer

### Alignment (DTW)
- Use constrained DTW
- Only search small window near current reference index
- Output aligned reference index and path

### Difference Computation
- Compare live vs aligned reference
- Compute numeric differences (angles, positions, timing)

### LLM Input
- Reference frame index
- Alignment cost
- Timing offset
- Pose differences

---

## Data Structures

PoseFeature:
- frameIndex
- timestampMs
- keypoints
- angles
- relPositions

AlignmentResult:
- alignedRefIndex
- dtwCost
- warpingPath

DifferenceSummary:
- matchedReferenceFrame
- alignmentCost
- timingOffset
- differences[]

---

## Runtime Flow

Offline:
1. Process reference video
2. Store feature sequence

Online:
1. Extract live pose
2. Update buffer
3. Run DTW on small reference window
4. Get aligned reference index
5. Compute differences
6. Send to LLM

---

## MVP
- Single reference video
- MoveNet
- Feature extraction
- Rolling buffer
- Constrained DTW
- Difference computation
- LLM instruction

---

## Future Improvements
- Phase segmentation
- Trend detection
- Severity thresholds
- Smart LLM triggering
- Audio integration

---

## Summary
DTW aligns motion.
System computes differences.
LLM explains corrections.