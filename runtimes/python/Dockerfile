FROM python:3.12-slim
RUN pip install --no-cache-dir polars==1.35.2 pandas==2.3.3 pyarrow==22.0.0 rapidfuzz==4.0.1 pillow==12.2.0 duckdb==1.4.3 matplotlib==3.10.8
COPY --chmod=0555 entrypoint.py /runtime/entrypoint.py
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
ENV MPLBACKEND=Agg MPLCONFIGDIR=/work/.mpl TMPDIR=/work
USER 65534:65534
CMD ["python", "-I", "/runtime/entrypoint.py"]
