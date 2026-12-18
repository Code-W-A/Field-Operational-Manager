"use client"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Camera, Download, ExternalLink } from "lucide-react"
import { useState } from "react"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { ShareImageButton } from "@/components/share-image-button"
import { safeImageFileName } from "@/lib/share-image"

interface ImageDefectViewerProps {
  imaginiDefecte?: Array<{
    url: string
    fileName: string
    uploadedAt: string
    uploadedBy: string
    compressed: boolean
  }>
  userRole: string
}

type DefectImageRow = NonNullable<ImageDefectViewerProps["imaginiDefecte"]>[number]

function safeFileName(name: string, fallback: string) {
  return safeImageFileName(name, fallback)
}

export function ImageDefectViewer({ imaginiDefecte, userRole }: ImageDefectViewerProps) {
  const [selectedImage, setSelectedImage] = useState<DefectImageRow | null>(null)

  // Nu afișăm componenta pentru tehnicieni sau dacă nu sunt imagini
  if (userRole === "tehnician" || !imaginiDefecte || imaginiDefecte.length === 0) {
    return null
  }

  const formatRoDate = (isoString: string) => {
    const d = new Date(isoString)
    const dd = String(d.getDate()).padStart(2, '0')
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const yyyy = d.getFullYear()
    return `${dd}-${mm}-${yyyy}`
  }
  const formatRoTime = (isoString: string) => {
    const d = new Date(isoString)
    const hh = String(d.getHours()).padStart(2, '0')
    const min = String(d.getMinutes()).padStart(2, '0')
    return `${hh}:${min}`
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Camera className="h-5 w-5" />
            Imagini defecte constatate de tehnician
          </CardTitle>
          <CardDescription>
            Imagini încărcate de tehnician cu defectele identificate ({imaginiDefecte.length} imagini)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {imaginiDefecte.map((image, index) => (
              <div key={image.url || `img-${index}`} className="space-y-2">
                <div
                  className="aspect-video relative rounded-lg overflow-hidden border bg-gray-100 cursor-pointer hover:shadow-md transition-shadow"
                  onClick={() => setSelectedImage(image)}
                >
                  <img
                    src={image.url}
                    alt={`Defect ${index + 1}`}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                  <div className="absolute top-2 right-2 flex gap-1">
                    <ShareImageButton
                      url={image.url}
                      fileName={safeFileName(image.fileName, "defect.jpg")}
                      shareTitle="Imagine defect"
                      variant="secondary"
                      className="h-8 w-8 p-0"
                      iconOnly
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8 w-8 p-0"
                      title="Deschide în filă nouă"
                      onClick={(e) => {
                        e.stopPropagation()
                        window.open(image.url, "_blank")
                      }}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium truncate">{image.fileName}</p>
                  </div>

                  <div className="text-xs text-gray-500 space-y-1">
                    <p>
                      <strong>Data:</strong> {formatRoDate(image.uploadedAt)}{" "}
                      <span className="mx-1">•</span> <strong>Ora:</strong> {formatRoTime(image.uploadedAt)}
                    </p>
                  </div>

                  <div className="mt-2 flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1"
                      onClick={() => window.open(image.url, "_blank")}
                    >
                      <Download className="mr-2 h-4 w-4" />
                      Descarcă
                    </Button>
                    <ShareImageButton
                      url={image.url}
                      fileName={safeFileName(image.fileName, "defect.jpg")}
                      shareTitle="Imagine defect"
                      className="flex-1"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

        
        </CardContent>
      </Card>

      {/* Dialog pentru vizualizarea imaginii mărite */}
      <Dialog open={!!selectedImage} onOpenChange={(open) => !open && setSelectedImage(null)}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-auto">
          {selectedImage && (
            <>
              <div className="flex justify-center">
                <img
                  src={selectedImage.url}
                  alt="Defect mărit"
                  className="max-h-[70vh] max-w-full rounded-lg object-contain"
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
                <ShareImageButton
                  url={selectedImage.url}
                  fileName={safeFileName(selectedImage.fileName, "defect.jpg")}
                  shareTitle="Imagine defect"
                />
                <Button variant="outline" size="sm" asChild>
                  <a href={selectedImage.url} download={safeFileName(selectedImage.fileName, "defect.jpg")}>
                    <Download className="mr-2 h-4 w-4" />
                    Descarcă
                  </a>
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
} 