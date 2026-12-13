from pathlib import Path
import zipfile, subprocess, json, hashlib, struct
from PIL import Image

media = Path(__file__).resolve().parent.parent
tool_dir = media / "tools"
archive = tool_dir / "ffmpeg-release-essentials.zip"
with zipfile.ZipFile(archive) as z:
    for base in ("ffmpeg.exe", "ffprobe.exe"):
        members = [n for n in z.namelist() if n.endswith("/bin/" + base)]
        if len(members) != 1:
            raise RuntimeError("Unexpected archive layout: " + base)
        (tool_dir / base).write_bytes(z.read(members[0]))
    license_members = [n for n in z.namelist() if n.endswith("/LICENSE")]
    if license_members:
        (tool_dir / "ffmpeg-LICENSE.txt").write_bytes(z.read(license_members[0]))

ffmpeg = str(tool_dir / "ffmpeg.exe")
ffprobe = str(tool_dir / "ffprobe.exe")
source = media / "jellyfish-crossota-noaa-original.mp4"
clip = media / "jellyfish-crossota-loop.mp4"
poster_png = tool_dir / "jellyfish-poster-frame.png"
poster = media / "jellyfish-crossota-poster.jpg"
original_url = "https://oceanexplorer.noaa.gov/wp-content/uploads/2018/07/0424-jelly-1920x1080-2.mp4"
source_page = "https://oceanexplorer.noaa.gov/multimedia/video-playlist-best-jellyfish/"
credit = "NOAA Ocean Exploration, 2016 Deepwater Exploration of the Marianas"

args = [ffmpeg, "-hide_banner", "-loglevel", "warning", "-n",
        "-ss", "21.0", "-i", str(source), "-t", "11.0", "-map", "0:v:0", "-an",
        "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart+use_metadata_tags", "-map_metadata", "0",
        "-metadata", "title=Crossota jellyfish at Enigma Seamount - NOAA 2016",
        "-metadata", "artist=NOAA Ocean Exploration",
        "-metadata", "credit=" + credit,
        "-metadata", "copyright=Public domain; NOAA Ocean Exploration",
        "-metadata", "source=" + source_page,
        "-metadata", "original_url=" + original_url,
        "-metadata", "comment=Excerpt 21.0-32.0 seconds from the NOAA original; audio removed; intended for repeat playback, not a seamless loop.",
        str(clip)]
subprocess.run(args, check=True)
subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "warning", "-n",
                "-i", str(clip), "-frames:v", "1", "-update", "1", str(poster_png)], check=True)
exif = Image.Exif()
exif[270] = "First decoded frame of the 21.0-32.0 s excerpt. Source: " + original_url
exif[315] = credit
exif[33432] = "Public domain; " + credit
Image.open(poster_png).convert("RGB").save(poster, quality=95, subsampling=0,
                                         optimize=True, exif=exif)
probe = json.loads(subprocess.check_output([ffprobe, "-v", "error",
              "-show_entries", "format=duration,size:format_tags:stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate,nb_frames",
              "-of", "json", str(clip)], text=True))
atoms = []
with clip.open("rb") as f:
    while True:
        raw = f.read(8)
        if len(raw) < 8: break
        size, name = struct.unpack(">I4s", raw)
        atoms.append(name.decode("ascii", "replace"))
        if size == 1:
            size = struct.unpack(">Q", f.read(8))[0]
            header = 16
        else:
            header = 8
        if size == 0: break
        f.seek(size - header, 1)
checks = {
    "onlyVideoStream": len(probe["streams"]) == 1 and probe["streams"][0]["codec_type"] == "video",
    "fullHd": probe["streams"][0]["width"] == 1920 and probe["streams"][0]["height"] == 1080,
    "yuv420p": probe["streams"][0]["pix_fmt"] == "yuv420p",
    "faststart": atoms.index("moov") < atoms.index("mdat"),
    "sourceUnmodified": hashlib.sha256(source.read_bytes()).hexdigest() == "4a43dac46c276edd8ceb258dea9cfaa3afc800d8b21a8725910739a54b22148d"
}
if not all(checks.values()):
    raise RuntimeError("Media validation failed: " + json.dumps(checks))
result = {"clip": probe, "clipSha256": hashlib.sha256(clip.read_bytes()).hexdigest(),
          "poster": {"file": poster.name, "size": Image.open(poster).size, "bytes": poster.stat().st_size,
                     "sha256": hashlib.sha256(poster.read_bytes()).hexdigest()},
          "atoms": atoms, "checks": checks, "requestedCutSeconds": [21.0, 32.0]}
(tool_dir / "preprocessing-result.json").write_text(json.dumps(result, indent=2), encoding="utf8")
print(json.dumps(result))

