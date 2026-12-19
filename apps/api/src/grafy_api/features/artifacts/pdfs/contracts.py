from pydantic import BaseModel, Field


class PdfInfoResponse(BaseModel):
    page_count: int = Field(ge=1, le=1024)
