package com.epam.indigoeln.eln.indigowrapper;

import com.epam.indigo.Indigo;
import com.epam.indigo.IndigoRenderer;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class IndigoRendererAPI {

    private final Indigo indigo;
    private final IndigoRenderer renderer;

    // render options live in the shared Indigo session, so setting them and rendering must not interleave
    public synchronized byte[] renderSvg(AbstractIndigoObject obj, int width, int height) {
        indigo.setOption("render-image-size", width, height);
        return renderer.renderToBuffer(obj.obj);
    }
}
