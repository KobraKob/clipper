"""
Command-line interface (CLI) for the Open-Source Video Clipper.
Built with Typer and Rich for clear interactive terminal output.
"""

from __future__ import annotations

import json
import logging
import pathlib
import sys
from typing import Optional

# Ensure UTF-8 streams on Windows to prevent UnicodeEncodeError with non-ASCII clip titles/quotes
if sys.platform == "win32":
    try:
        if sys.stdout and hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if sys.stderr and hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

import typer
from rich.console import Console
from rich.panel import Panel
from rich.table import Table

from .config import Settings, settings as default_settings
from .cut import cut
from .pipeline import get_transcript, rerender_clip, run_pipeline
from .scoring import rank
from .candidates import build_candidates, prefilter

app = typer.Typer(
    name="clipper",
    help="AI Video Clipper: Extract vertical high-retention clips with animated subtitles.",
    add_completion=False,
)
console = Console(highlight=False, legacy_windows=False)


def _setup_logging(verbose: bool) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%H:%M:%S",
    )


def _model_overrides(provider: Optional[str], model: Optional[str]) -> dict[str, str]:
    """Map an explicit --model override to the active provider's Settings fields."""
    clean_model = (model or "").strip()
    if not clean_model:
        return {}
    target_provider = (
        provider or default_settings.llm_provider or default_settings.provider
    ).lower().strip()
    mapping = {
        "gemini": {"gemini_model": clean_model},
        "openrouter": {"openrouter_model": clean_model},
        "groq": {"groq_fast": clean_model, "groq_strong": clean_model},
        "local": {"ollama_fast": clean_model, "ollama_strong": clean_model},
    }
    return mapping.get(target_provider, {})


@app.command()
def run(
    source: str = typer.Argument(..., help="Path to local video file or URL (YouTube, etc.)."),
    clips: int = typer.Option(5, "--clips", "-n", min=1, max=10, help="Number of top clips to export (1–10)."),
    provider: Optional[str] = typer.Option(
        None, "--provider", "-p", help="Provider switch ('local', 'groq', 'openrouter', or 'gemini'). Overrides .env."
    ),
    model: Optional[str] = typer.Option(
        None, "--model", help="Optional LLM model override (e.g. gemini-3.5-flash-lite, gemini-3-flash-preview)."
    ),
    vertical: bool = typer.Option(
        True, "--vertical/--no-vertical", help="Reframe clips into 9:16 vertical video with face tracking."
    ),
    captions: bool = typer.Option(
        True, "--captions/--no-captions", help="Burn word-by-word animated karaoke subtitles."
    ),
    workdir: str = typer.Option("workdir", "--workdir", "-w", help="Working cache directory."),
    outdir: str = typer.Option("outputs", "--outdir", "-o", help="Final clips destination directory."),
    shortlist: Optional[int] = typer.Option(None, "--shortlist", help="Shortlist size for stage 2 strong LLM."),
    caption_style: Optional[str] = typer.Option(
        None, "--caption-style", "-s", help="Caption look (see `caption-styles`). Default from CAPTION_STYLE in .env."
    ),
    caption_position: Optional[str] = typer.Option(
        None, "--caption-position", help="Override caption position: bottom | middle | top."
    ),
    layout: Optional[str] = typer.Option(
        None, "--layout", help="fill = face-tracked full-screen crop (default) | fit_blur = blurred backdrop | split_screen | dual_focus."
    ),
    dual_focus_settings: Optional[str] = typer.Option(
        None, "--dual-focus-settings", help="Path to validated dual_focus_settings.json when --layout dual_focus is used."
    ),
    template: str = typer.Option("none", "--template", help="Social frame: none | x | instagram | headline."),
    template_display_name: str = typer.Option("Your Name", "--template-name", help="Display name shown in social templates."),
    template_handle: str = typer.Option("@yourhandle", "--template-handle", help="Handle shown in social templates."),
    seo: Optional[bool] = typer.Option(
        None, "--seo/--no-seo", help="Generate title, description and hashtags for every clip."
    ),
    min_height: Optional[int] = typer.Option(
        None, "--min-height", help="Minimum source resolution to download (short side). Default 1080."
    ),
    encoder: Optional[str] = typer.Option(
        None, "--encoder", help="Video encoder: auto | h264_nvenc | libx264 | h264_qsv."
    ),
    trim_silence: bool = typer.Option(
        False, "--trim-silence/--no-trim-silence", help="Trim pauses >0.4s and filler words (um/uh)."
    ),
    hook_overlay: bool = typer.Option(
        True, "--hook-overlay/--no-hook-overlay", help="Big opening hook headline for first 2.5s."
    ),
    progress_bar: bool = typer.Option(
        False, "--progress-bar/--no-progress-bar", help="Animated bottom progress bar."
    ),
    loudnorm: bool = typer.Option(
        True, "--loudnorm/--no-loudnorm", help="Normalize audio loudness to -14 LUFS."
    ),
    soundtrack: Optional[str] = typer.Option(
        None, "--soundtrack", help="Optional uploaded music file. Clipper analyzes tempo/energy and chooses a section per clip."
    ),
    soundtrack_volume: float = typer.Option(
        0.18, "--soundtrack-volume", min=0.05, max=0.4, help="Soundtrack mix level (0.05–0.40); voice is automatically ducked."
    ),
    soundtrack_mode: str = typer.Option("auto", "--soundtrack-mode", help="Soundtrack selection: auto or manual."),
    soundtrack_start: float = typer.Option(0.0, "--soundtrack-start", min=0.0, help="Manual soundtrack section start in seconds."),
    soundtrack_end: Optional[float] = typer.Option(None, "--soundtrack-end", min=0.0, help="Manual soundtrack section end in seconds."),
    soundtrack_overflow: str = typer.Option("trim", "--soundtrack-overflow", help="Manual section behaviour when longer than a clip: trim or loop."),
    cover: bool = typer.Option(
        True, "--cover/--no-cover", help="Extract sharpest thumbnail cover frame."
    ),
    force_ipv4: Optional[bool] = typer.Option(
        None, "--force-ipv4/--no-force-ipv4", help="Force IPv4 connection in yt-dlp to bypass IPv6 DNS resolution issues."
    ),
    proxy: Optional[str] = typer.Option(
        None, "--proxy", help="Proxy URL for yt-dlp downloads (e.g. http://127.0.0.1:7890)."
    ),
    selection_mode: Optional[str] = typer.Option(
        None, "--selection-mode", help="Clip selection mode: hybrid | heatmap | llm."
    ),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Enable verbose debug logging."),
) -> None:
    """Run full automated clipping pipeline."""
    _setup_logging(verbose)
    console.print(
        Panel.fit(
            f"[bold cyan]AI Video Clipper[/bold cyan]\n"
            f"[yellow]Source:[/yellow] {source}\n"
            f"[yellow]Clips requested:[/yellow] {clips} | [yellow]Provider:[/yellow] {provider or default_settings.provider}\n"
            f"[yellow]Vertical 9:16:[/yellow] {vertical} | [yellow]Captions:[/yellow] {captions}\n"
            f"[yellow]Encoder:[/yellow] {encoder or default_settings.video_encoder}\n"
            f"[yellow]Retention:[/yellow] Hook: {hook_overlay} | Loudnorm: {loudnorm} | Trim: {trim_silence} | Progress: {progress_bar}",
            title="Pipeline Initializing",
        )
    )

    custom_settings = Settings.create_custom(
        provider=provider,
        shortlist=shortlist,
        caption_position=caption_position,
        min_source_height=min_height,
        video_encoder=encoder,
        ytdlp_force_ipv4=force_ipv4,
        ytdlp_proxy=proxy,
        clip_selection_mode=selection_mode,
        **_model_overrides(provider, model),
    )

    try:
        parsed_dual_focus_settings: Optional[dict] = None
        if dual_focus_settings:
            df_cfg_path = pathlib.Path(dual_focus_settings)
            if not df_cfg_path.is_file():
                raise FileNotFoundError(f"Dual Focus settings file not found: {df_cfg_path}")
            parsed_dual_focus_settings = json.loads(df_cfg_path.read_text(encoding="utf-8"))

        manifest = run_pipeline(
            source=source,
            n_clips=clips,
            vertical=vertical,
            captions=captions,
            work_dir=pathlib.Path(workdir),
            output_dir=pathlib.Path(outdir),
            app_settings=custom_settings,
            caption_style=caption_style,
            layout=layout,
            seo=seo,
            encoder=encoder,
            trim_silence=trim_silence,
            hook_overlay=hook_overlay,
            progress_bar=progress_bar,
            loudnorm=loudnorm,
            cover_frame=cover,
            soundtrack_path=pathlib.Path(soundtrack) if soundtrack else None,
            soundtrack_volume=soundtrack_volume,
            soundtrack_mode=soundtrack_mode,
            soundtrack_start=soundtrack_start,
            soundtrack_end=soundtrack_end,
            soundtrack_overflow=soundtrack_overflow,
            template=template,
            template_display_name=template_display_name,
            template_handle=template_handle,
            dual_focus_settings=parsed_dual_focus_settings,
        )

        try:
            table = Table(title="Generated Clips Summary", show_header=True, header_style="bold green")

            table.add_column("Rank", style="dim", width=6)
            table.add_column("Score", justify="right", width=7)
            table.add_column("Title", style="bold")
            table.add_column("Duration", justify="right", width=10)
            table.add_column("File", style="cyan")

            for c in manifest.get("clips", []):
                table.add_row(
                    str(c["rank"]),
                    f"{c['score']}/100",
                    str(c["title"]),
                    f"{c['duration']}s",
                    pathlib.Path(c["file"]).name,
                )

            console.print(table)
            console.print(
                f"\n[bold green]Success![/bold green] All clips exported to [cyan]{pathlib.Path(outdir).resolve()}[/cyan]"
            )
        except Exception:
            # Table printing formatting failure must never fail an already-completed pipeline
            print(f"Success! {len(manifest.get('clips', []))} clips exported to {pathlib.Path(outdir).resolve()}")

    except Exception as exc:
        console.print(f"[bold red]Error running pipeline:[/bold red] {exc}")
        if verbose:
            console.print_exception()
        raise typer.Exit(code=1)


@app.command("caption-styles")
def caption_styles(
    as_json: bool = typer.Option(False, "--json", help="Machine-readable output (used by the web UI)."),
) -> None:
    """List the available caption styles."""
    import json as _json

    from .captions import list_styles

    styles = list_styles()
    if as_json:
        typer.echo(_json.dumps(styles))
        return
    table = Table(title="Caption styles", header_style="bold magenta")
    table.add_column("Key", style="cyan")
    table.add_column("Name")
    table.add_column("Look")
    for st in styles:
        table.add_row(st["key"], st["label"], st["description"])
    console.print(table)


@app.command()
def publish(
    manifest: str = typer.Argument(..., help="Path to the outputs/metadata.json written by `run`."),
    rank: int = typer.Option(..., "--rank", "-r", help="Clip rank to publish (see the manifest)."),
    platform: str = typer.Option("both", "--platform", "-p", help="youtube | instagram | both"),
    privacy: Optional[str] = typer.Option(None, "--privacy", help="YouTube privacy: private | unlisted | public."),
    reauth: bool = typer.Option(False, "--reauth", help="Force re-authentication with Google/YouTube account."),
    verbose: bool = typer.Option(False, "--verbose", "-v"),
) -> None:
    """Upload a finished clip to YouTube Shorts and/or Instagram Reels using its generated metadata."""
    import json as _json

    from .config import settings as _settings
    from .publish import PublishError, update_manifest

    _setup_logging(verbose)
    targets = ["youtube", "instagram"] if platform == "both" else [platform]

    def _cli_progress(plat: str, frac: float):
        if frac < 0:
            console.print(f"[bold red][upload] {plat.capitalize()} upload failed.[/bold red]")
        elif frac >= 1.0:
            console.print(f"[bold green][upload] {plat.capitalize()} upload complete (100%).[/bold green]")
        else:
            pct = max(0, min(99, int(frac * 100)))
            console.print(f"[cyan][upload] {plat.capitalize()} progress: {pct}%[/cyan]")

    try:
        result = update_manifest(pathlib.Path(manifest), rank, targets, _settings, privacy, on_progress=_cli_progress, force_reauth=reauth)
    except PublishError as exc:
        console.print(f"[bold red]Publish failed:[/bold red] {exc}")
        raise typer.Exit(code=1)
    typer.echo(_json.dumps(result, indent=2))
    if any(v.get("status") == "error" for v in result.values() if v.get("status")):
        raise typer.Exit(code=2)


@app.command()
def rerender(
    manifest: str = typer.Argument(..., help="Path to outputs/<job_id>/metadata.json."),
    rank: int = typer.Option(..., "--rank", "-r", help="Rank number of the clip to re-render."),
    start: float = typer.Option(..., "--start", "-s", help="New start timestamp in seconds."),
    end: float = typer.Option(..., "--end", "-e", help="New end timestamp in seconds."),
    layout: Optional[str] = typer.Option(None, "--layout", help="Override layout: fill | fit_blur | original."),
    caption_style: Optional[str] = typer.Option(None, "--caption-style", help="Override caption style."),
    template: Optional[str] = typer.Option(None, "--template", help="Override social frame: none | x | instagram | headline."),
    template_display_name: Optional[str] = typer.Option(None, "--template-name", help="Override social display name."),
    template_handle: Optional[str] = typer.Option(None, "--template-handle", help="Override social handle."),
    encoder: Optional[str] = typer.Option(None, "--encoder", help="Override video encoder: auto | h264_nvenc | libx264 | h264_qsv."),
    verbose: bool = typer.Option(False, "--verbose", "-v"),
) -> None:
    """Re-render an edited clip with new timestamps, reusing the cached transcript."""
    _setup_logging(verbose)

    try:
        updated = rerender_clip(
            manifest_path=pathlib.Path(manifest),
            rank=rank,
            start=start,
            end=end,
            layout=layout,
            caption_style=caption_style,
            encoder=encoder,
            template=template,
            template_display_name=template_display_name,
            template_handle=template_handle,
        )
        console.print(
            f"[bold green]Re-render complete![/bold green] Clip {rank} duration: {updated['duration']}s -> {updated['file']}"
        )
    except Exception as exc:
        console.print(f"[bold red]Re-render failed:[/bold red] {exc}")
        if verbose:
            console.print_exception()
        raise typer.Exit(code=1)


@app.command()
def schedule(
    manifest: str = typer.Argument(..., help="Path to outputs/<job_id>/metadata.json."),
    rank: int = typer.Option(..., "--rank", "-r", help="Clip rank to schedule."),
    time: str = typer.Option(..., "--time", "-t", help="Target UTC ISO time (e.g. 2026-10-15T18:00:00Z)."),
    platform: str = typer.Option("youtube", "--platform", "-p", help="youtube | instagram | both"),
) -> None:
    """Schedule a finished clip for automated distribution at a specific time."""
    from .distribution import schedule_clip_post
    try:
        schedule_clip_post(pathlib.Path(manifest), rank, platform, time)
        console.print(f"[bold green]Clip #{rank} scheduled for {time} on {platform}![/bold green]")
    except Exception as exc:
        console.print(f"[bold red]Scheduling failed:[/bold red] {exc}")
        raise typer.Exit(code=1)


@app.command(name="process-queue")
def process_queue(
    outdir: str = typer.Option("outputs", "--outdir", "-o", help="Outputs directory to scan."),
) -> None:
    """Check posting queue and upload clips whose scheduled time has arrived."""
    from .config import settings as _s
    from .distribution import process_posting_queue
    results = process_posting_queue(pathlib.Path(outdir), _s)
    console.print(f"[bold cyan]Queue check complete: {len(results)} items processed.[/bold cyan]")


@app.command()
def analytics(
    manifest: str = typer.Argument(..., help="Path to outputs/<job_id>/metadata.json."),
) -> None:
    """Fetch live YouTube performance analytics for published clips in a job."""
    from .config import settings as _s
    from .distribution import refresh_manifest_analytics
    try:
        data = refresh_manifest_analytics(pathlib.Path(manifest), _s)
        console.print(f"[bold green]Analytics updated for {len(data.get('clips', []))} clips![/bold green]")
    except Exception as exc:
        console.print(f"[bold red]Analytics refresh failed:[/bold red] {exc}")
        raise typer.Exit(code=1)


@app.command()
def transcribe(
    source: str = typer.Argument(..., help="Path to video or audio file."),
    provider: Optional[str] = typer.Option(None, "--provider", "-p", help="Provider ('local', 'groq', 'openrouter', or 'gemini')."),
    workdir: str = typer.Option("workdir", "--workdir", "-w", help="Working cache directory."),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Verbose logs."),
) -> None:
    """Extract audio and transcribe, writing transcript.json to workdir."""
    _setup_logging(verbose)
    from .ingest import extract_audio, is_url, download

    job_path = pathlib.Path(workdir) / "transcribe_job"
    job_path.mkdir(parents=True, exist_ok=True)

    if is_url(source):
        video = download(source, job_path)
    else:
        video = pathlib.Path(source)

    wav = job_path / "audio.wav"
    if not wav.exists():
        extract_audio(video, wav)

    custom_settings = Settings.create_custom(provider=provider)
    data = get_transcript(wav, job_path, s=custom_settings)

    console.print(
        f"[green]Transcription complete![/green] Language: [cyan]{data.get('language')}[/cyan], "
        f"Segments: [cyan]{len(data.get('segments', []))}[/cyan]"
    )
    console.print(f"Saved to: [bold]{job_path / 'transcript.json'}[/bold]")


@app.command()
def score_only(
    transcript_file: str = typer.Argument(..., help="Path to existing transcript.json."),
    clips: int = typer.Option(5, "--clips", "-n", min=1, max=10, help="Number of clips to select (1–10)."),
    provider: Optional[str] = typer.Option(None, "--provider", "-p", help="LLM Provider ('local', 'groq', 'openrouter', or 'gemini')."),
    model: Optional[str] = typer.Option(None, "--model", help="Optional LLM model override (e.g. gemini-3.5-flash-lite)."),
) -> None:
    """Score candidates from an existing transcript.json without video re-encoding."""
    p = pathlib.Path(transcript_file)
    if not p.exists():
        console.print(f"[red]Transcript file not found:[/red] {transcript_file}")
        raise typer.Exit(code=1)

    data = json.loads(p.read_text(encoding="utf-8"))
    segments = data.get("segments", [])
    custom_settings = Settings.create_custom(provider=provider, **_model_overrides(provider, model))

    from .providers import get_llm

    llm = get_llm(custom_settings)
    cands = prefilter(build_candidates(segments))
    top = rank(cands, llm, n=clips, shortlist_size=custom_settings.shortlist)

    table = Table(title="Scored Clip Recommendations", show_header=True, header_style="bold blue")
    table.add_column("Rank", width=5)
    table.add_column("Score", width=7)
    table.add_column("Time Window", width=16)
    table.add_column("Title")
    table.add_column("Hook")

    for idx, c in enumerate(top, 1):
        table.add_row(
            str(idx),
            f"{c.get('score', 0)}/100",
            f"{c['start']:.1f}s - {c['end']:.1f}s",
            c.get("title", ""),
            c.get("hook", "")[:50] + "...",
        )

    console.print(table)


@app.command()
def cut_clip(
    source: str = typer.Argument(..., help="Path to video."),
    start: float = typer.Option(..., "--start", "-s", help="Start time in seconds."),
    end: float = typer.Option(..., "--end", "-e", help="End time in seconds."),
    output: str = typer.Option("cut.mp4", "--out", "-o", help="Output file path."),
) -> None:
    """Perform frame-accurate cutting on a video clip."""
    out_path = pathlib.Path(output)
    cut(pathlib.Path(source), start, end, out_path)
    console.print(f"[green]Cut saved to:[/green] [bold]{out_path.resolve()}[/bold]")


@app.command("ab-stats")
def ab_stats(
    log_file: str = typer.Option("clips.jsonl", "--file", "-f", help="Path to clips.jsonl log file."),
) -> None:
    """Display A/B test distribution comparing replay-peak heatmap clips vs LLM clips."""
    p = pathlib.Path(log_file)
    if not p.exists():
        console.print(f"[yellow]No log file found at {p.resolve()}. No clips recorded yet.[/yellow]")
        return

    records = []
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                records.append(json.loads(line))
            except Exception:
                pass

    if not records:
        console.print("[yellow]No valid records in clips.jsonl.[/yellow]")
        return

    table = Table(title="Replay-Peak vs LLM A/B Tracking", header_style="bold green")
    table.add_column("Source", style="cyan")
    table.add_column("Total Generated", justify="right")
    table.add_column("Uploaded to YouTube", justify="right")
    table.add_column("Avg Final Score", justify="right")

    sources = ("heatmap", "llm", "hybrid")
    for src in sources:
        matching = [r for r in records if r.get("source") == src]
        total = len(matching)
        uploaded = sum(1 for r in matching if r.get("youtube_video_id"))
        avg_score = (
            sum(float(r.get("final_score", 0.0)) for r in matching) / total
            if total > 0
            else 0.0
        )
        table.add_row(
            src.capitalize(),
            str(total),
            str(uploaded),
            f"{avg_score:.2f}",
        )

    console.print(table)
    console.print(f"[dim]Total clips logged: {len(records)} across {p.resolve()}[/dim]")


@app.command("dual-focus")
def dual_focus(
    source: str = typer.Argument(..., help="Path to source video file."),
    settings_file: str = typer.Option(..., "--settings-file", "-c", help="Path to validated dual_focus_settings.json."),
    job_id: str = typer.Option(..., "--job-id", help="Job identifier for manifest and progress tracking."),
    workdir: str = typer.Option("workdir", "--workdir", "-w", help="Job working directory."),
    outdir: str = typer.Option("outputs", "--outdir", "-o", help="Job output directory."),
    encoder: Optional[str] = typer.Option(None, "--encoder", help="Video encoder: auto | h264_nvenc | libx264 | h264_qsv."),
    loudnorm: bool = typer.Option(True, "--loudnorm/--no-loudnorm", help="Normalize audio loudness to -14 LUFS."),
    captions: bool = typer.Option(False, "--captions/--no-captions", help="Transcribe speech and burn animated captions."),
    caption_style: Optional[str] = typer.Option(None, "--caption-style", "-s", help="Caption preset key when --captions is enabled."),
    provider: Optional[str] = typer.Option(None, "--provider", "-p", help="Transcription/AI provider override: local | groq | openrouter | gemini."),
    model: Optional[str] = typer.Option(None, "--model", help="Optional LLM model override (e.g. gemini-3.5-flash-lite)."),
    hook_overlay: bool = typer.Option(False, "--hook-overlay/--no-hook-overlay", help="Burn opening label headline for first 2.5s."),
    progress_bar: bool = typer.Option(False, "--progress-bar/--no-progress-bar", help="Render animated bottom progress bar."),
    template: str = typer.Option("none", "--template", help="Social frame: none | x | instagram | headline."),
    template_display_name: str = typer.Option("Your Name", "--template-name", help="Display name shown in social templates."),
    template_handle: str = typer.Option("@yourhandle", "--template-handle", help="Handle shown in social templates."),
    soundtrack: Optional[str] = typer.Option(None, "--soundtrack", help="Optional background soundtrack audio file."),
    soundtrack_volume: float = typer.Option(0.18, "--soundtrack-volume", min=0.05, max=0.4, help="Soundtrack mix level (0.05-0.40)."),
    soundtrack_mode: str = typer.Option("auto", "--soundtrack-mode", help="Soundtrack selection: auto or manual."),
    soundtrack_start: float = typer.Option(0.0, "--soundtrack-start", min=0.0, help="Manual soundtrack section start in seconds."),
    soundtrack_end: Optional[float] = typer.Option(None, "--soundtrack-end", min=0.0, help="Manual soundtrack section end in seconds."),
    soundtrack_overflow: str = typer.Option("trim", "--soundtrack-overflow", help="Manual section behavior: trim or loop."),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Enable verbose debug logging."),
) -> None:
    """Render a Dual Focus Crop 9:16 video from two static source crop regions."""
    _setup_logging(verbose)
    from .dual_focus import render_dual_focus_video, sanitize_error_message

    cfg_path = pathlib.Path(settings_file)
    if not cfg_path.is_file():
        console.print("[bold red]Dual Focus configuration file not found.[/bold red]")
        raise typer.Exit(code=1)

    try:
        raw_settings = json.loads(cfg_path.read_text(encoding="utf-8"))
        manifest = render_dual_focus_video(
            source_path=pathlib.Path(source),
            out_dir=pathlib.Path(outdir),
            raw_settings=raw_settings,
            job_id=job_id,
            work_dir=pathlib.Path(workdir),
            encoder=encoder,
            loudnorm=loudnorm,
            captions=captions,
            caption_style=caption_style,
            provider=provider,
            hook_overlay=hook_overlay,
            progress_bar=progress_bar,
            soundtrack_path=pathlib.Path(soundtrack) if soundtrack else None,
            soundtrack_volume=soundtrack_volume,
            soundtrack_mode=soundtrack_mode,
            soundtrack_start=soundtrack_start,
            soundtrack_end=soundtrack_end,
            soundtrack_overflow=soundtrack_overflow,
            template=template,
            template_display_name=template_display_name,
            template_handle=template_handle,
            app_settings=(
                Settings.create_custom(
                    provider=provider,
                    video_encoder=encoder,
                    **_model_overrides(provider, model),
                )
                if (encoder or provider or model)
                else default_settings
            ),
        )
        clip = (manifest.get("clips") or [{}])[0]
        console.print(
            f"[bold green]Dual Focus render complete![/bold green] Output: {pathlib.Path(str(clip.get('file', ''))).name}"
        )
    except Exception as exc:
        safe_msg = sanitize_error_message(str(exc))
        console.print(f"[bold red]Dual Focus render failed:[/bold red] {safe_msg}")
        if verbose:
            console.print_exception()
        raise typer.Exit(code=1)


if __name__ == "__main__":
    app()
